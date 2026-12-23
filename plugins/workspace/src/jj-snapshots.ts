import { Deferred, Effect, Ref } from 'effect'

/** One folder with a recording under way. `next` is the one that starts when it ends, for everybody who arrived since. */
interface Folder<E> {
  readonly next: Deferred.Deferred<void, E> | undefined
}

/** How one read is run: by itself, or after a recording it shares with other reads of the folder. */
export interface SnapshotRead<A, E, R> {
  readonly cwd: string
  /** The command as it is: it records the working copy, then answers. */
  readonly recording: Effect.Effect<A, E, R>
  /** The recording alone. */
  readonly snapshot: Effect.Effect<void, E, R>
  /** The same command over what was last recorded: it takes no lock. */
  readonly recorded: Effect.Effect<A, E, R>
  /** Bounds the wait for a shared recording: the caller stops waiting, the recording goes on. */
  readonly bounded: (wait: Effect.Effect<void, E>) => Effect.Effect<void, E>
}

/**
 * A `jj` read that must see fresh edits records the working copy first, under a lock every workspace of the repository
 * shares. Each such command runs to its own end (`ToCompletion`), so readers that ask faster than the lock is handed out
 * pile up: 14 `jj status` for one folder were found waiting at once, and every other `jj` on the machine behind them
 * (2026-12-23).
 *
 * So one folder has at most one recording running and one waiting. A read that finds the folder idle runs as it is. A read
 * that arrives while a recording runs cannot use it, since the edit it must see may be newer than what was recorded: it
 * waits for the next one, with everybody else who arrived meanwhile, and then reads without the lock.
 */
export const makeJjSnapshots = Effect.fn('jj snapshots make')(function* <E>() {
  const folders = yield* Ref.make<ReadonlyMap<string, Folder<E>>>(new Map())

  /** Ends a recording: the folder is idle again, or the readers waiting for it are handed the next recording. */
  const finish = (cwd: string) =>
    Ref.modify(folders, (map): readonly [Folder<E>['next'], ReadonlyMap<string, Folder<E>>] => {
      const next = map.get(cwd)?.next
      const after = new Map(map)
      if (next === undefined) after.delete(cwd)
      else after.set(cwd, { next: undefined })

      return [next, after]
    })

  /** Runs the recordings that were asked for meanwhile, one after the other, until nobody waits. */
  const drain = Effect.fnUntraced(function* <R>(cwd: string, first: Folder<E>['next'], snapshot: Effect.Effect<void, E, R>) {
    let next = first
    while (next !== undefined) {
      const exit = yield* Effect.exit(snapshot)
      // The folder moves on before the answer is out: a read that arrives now must not join a recording that ended.
      const following = yield* finish(cwd)
      yield* Deferred.done(next, exit)
      next = following
    }
  })

  const read = <A, R>(request: SnapshotRead<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const { cwd, snapshot } = request
        const waiting = yield* Ref.modify(folders, (map): readonly [Folder<E>['next'], ReadonlyMap<string, Folder<E>>] => {
          const folder = map.get(cwd)
          if (folder?.next !== undefined) return [folder.next, map]
          const next = folder === undefined ? undefined : Deferred.makeUnsafe<void, E>()

          return [next, new Map(map).set(cwd, { next })]
        })
        if (waiting === undefined) {
          const answer = Deferred.makeUnsafe<A, E>()
          // Detached, so a caller that goes away cuts neither its command nor the reads behind it.
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              const exit = yield* Effect.exit(request.recording)
              const next = yield* finish(cwd)
              yield* Deferred.done(answer, exit)
              yield* drain(cwd, next, snapshot)
            }),
          )

          return yield* restore(Deferred.await(answer))
        }
        yield* restore(request.bounded(Deferred.await(waiting)))

        return yield* restore(request.recorded)
      }),
    )

  return { read }
})
