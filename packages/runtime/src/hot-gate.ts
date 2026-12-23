import { Effect, FileSystem, Path, Ref, Semaphore, SubscriptionRef } from 'effect'
import type { HotSources } from '@notrecode/runtime-contracts/services'

/**
 * `PluginControl.hotSources` (`HotSources`) and the side `watchHotBuiltins` reads: whether an update holds it now, and
 * the one place it leaves what to do with the held saves on release. Made at boot, before the watcher, so the plugin
 * manager can hold it from its first land.
 */
export interface HotGate extends HotSources {
  readonly held: Effect.Effect<boolean>
  /**
   * The commit the checkout holds and this process runs, for a server that follows updates: null while an update moves the
   * checkout, and after one that waits for its restart. A page built from the checkout may be served only while it is set.
   */
  readonly serves: SubscriptionRef.SubscriptionRef<string | null>
  /**
   * Runs one reload of the watcher: one at a time, and `hold` waits for the one that runs. It covers the reload itself,
   * never the close of the generation it replaced: that waits for the calls still running in it, and the update that
   * holds is one of them.
   */
  readonly serving: <A, E, R>(reload: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly onRelease: (resume: (input: { readonly reload: boolean }) => Effect.Effect<void>) => Effect.Effect<void>
  /** Records directories a hot watcher will serve in place; plugin package sources serve TS sources only. */
  readonly watch: (input: { readonly directories: ReadonlyArray<string>; readonly sourceFiles: boolean }) => Effect.Effect<void>
}

/** How long `hold` waits for a running reload: one that hands the server over may take its full start, and an update must not hang on it. */
const holdPatience = '30 seconds'

export const makeHotGate = Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const held = yield* Ref.make(false)
  const serves = yield* SubscriptionRef.make<string | null>(null)
  const turn = yield* Semaphore.make(1)
  const resume = yield* Ref.make<(input: { readonly reload: boolean }) => Effect.Effect<void>>(() => Effect.void)
  const watched = yield* Ref.make<ReadonlyArray<{ readonly directory: string; readonly sourceFiles: boolean }>>([])
  const sourceFile = (file: string) =>
    /\.(?:ts|tsx|mts)$/u.test(file) && !/\.test\.tsx?$/u.test(file) && !file.split(/[\\/]/u).some(part => part.startsWith('.'))
  const release: HotGate['release'] = input =>
    Effect.gen(function* () {
      if (!(yield* Ref.getAndSet(held, false))) return
      yield* Effect.flatMap(Ref.get(resume), next => next(input))
    })
  const gate: HotGate = {
    held: Ref.get(held),
    serves,
    hold: Ref.set(held, true).pipe(
      Effect.andThen(SubscriptionRef.set(serves, null)),
      Effect.andThen(turn.withPermit(Effect.void)),
      Effect.timeoutOption(holdPatience),
      Effect.asVoid,
      // The update that asked is gone before it moved anything: nobody else would let go, and the saves are a person's.
      Effect.onInterrupt(() => release({ reload: true })),
    ),
    serving: turn.withPermit,
    release,
    onRelease: next => Ref.set(resume, next),
    watch: input =>
      Ref.update(watched, current => [
        ...current,
        ...input.directories.map(directory => ({ directory: path.resolve(directory), sourceFiles: input.sourceFiles })),
      ]),
    covers: input =>
      Effect.gen(function* () {
        const watches = yield* Ref.get(watched)
        const files = input.files.map(file => path.resolve(input.root, file))
        const served =
          files.length > 0 &&
          files.every(file =>
            watches.some(entry => {
              if (!file.startsWith(`${entry.directory}${path.sep}`)) return false
              return !entry.sourceFiles || sourceFile(file.slice(entry.directory.length + path.sep.length))
            }),
          )
        if (!served) return false
        const { otherHolders } = yield* Effect.promise(() => import('./hot-holders.ts'))

        return yield* otherHolders(input.root).pipe(
          Effect.map(holders => files.every(file => holders(file).length === 0)),
          // A checkout whose imports cannot be read proves nothing: the restart is the answer that is always right.
          Effect.orElseSucceed(() => false),
          Effect.provideService(Path.Path, path),
          Effect.provideService(FileSystem.FileSystem, fs),
        )
      }),
  }

  return gate
})
