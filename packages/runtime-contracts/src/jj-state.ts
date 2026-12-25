import { Deferred, Effect, Exit, FileSystem, Option, Path } from 'effect'

/**
 * A jj repository's operation heads, read from `.jj/repo/op_heads/heads/` without starting a process: every command that
 * changed the repository moves them, the snapshot of an edit included. A secondary workspace's `.jj/repo` is a file naming
 * the repository. None for a folder that is no jj repository or that this cannot read: it is then always read in full.
 */
const operationHeads = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const link = path.join(root, '.jj', 'repo')
    const repository = (yield* fs.stat(link)).type === 'Directory' ? link : path.resolve(path.join(root, '.jj'), (yield* fs.readFileString(link)).trim())
    const heads = yield* fs.readDirectory(path.join(repository, 'op_heads', 'heads'))

    return heads.length === 0 ? Option.none<string>() : Option.some(heads.toSorted().join(','))
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/** One read of a repository that is answered from the last one while the repository has not moved. */
interface UnmovedRead<A, E, R> {
  readonly root: string
  /** Names the read. The last answer of each name is kept per repository, so what changes from call to call goes in `asked`. */
  readonly name: string
  /** What else the answer follows, such as the revisions asked for: another value reads again. */
  readonly asked?: string
  readonly read: Effect.Effect<A, E, R>
}

/**
 * Reads that depend on nothing but the repository: the last answer holds until its operation heads change, and callers
 * that ask while the read runs share it. The heads are looked at before the read starts and by every caller, so nobody is
 * answered with less than the repository held when they asked. A failed read is not kept, and only the `atMost` answers
 * read last are.
 *
 * An edit of jj's own configuration (a `trunk()` alias) moves no heads: it counts from the next operation on.
 */
const makeUnmovedReads = <A, E>(options: { readonly atMost: number }) => {
  const kept = new Map<string, { readonly state: string; readonly answer: Deferred.Deferred<A, E> }>()

  return <R>(request: UnmovedRead<A, E, R>): Effect.Effect<A, E, R | FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const heads = yield* operationHeads(request.root)
      if (Option.isNone(heads)) return yield* request.read
      const key = `${request.root}\u0000${request.name}`
      const state = `${heads.value}\u0000${request.asked ?? ''}`
      const last = kept.get(key)
      if (last !== undefined && last.state === state) return yield* Deferred.await(last.answer)
      const entry = { state, answer: Deferred.makeUnsafe<A, E>() }
      kept.delete(key)
      kept.set(key, entry)
      const [oldest] = kept.keys()
      if (kept.size > options.atMost && oldest !== undefined) kept.delete(oldest)
      // Detached, so a caller that goes away does not cut the read of the ones beside it.
      yield* Effect.forkDetach(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(request.read)
          if (Exit.isFailure(exit) && kept.get(key) === entry) kept.delete(key)
          yield* Deferred.done(entry.answer, exit)
        }),
      )

      return yield* Deferred.await(entry.answer)
    })
}

/** Whether a jj repository moved since it was last read, told from its files, and the reads that need not run again until it does. */
export const JjState = { operationHeads, makeUnmovedReads }
