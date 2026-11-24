import { Deferred, Effect } from 'effect'

/** Resolves on SIGINT or SIGTERM, so a long-running command closes its scope and the process exits cleanly. */
export const whenStopped = Effect.gen(function* () {
  const stopped = yield* Deferred.make<void>()
  const signals = ['SIGINT', 'SIGTERM'] as const
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      signals.map(signal => {
        const handler = () => Effect.runFork(Deferred.succeed(stopped, undefined))
        globalThis.process.once(signal, handler)
        return { signal, handler }
      }),
    ),
    registered =>
      Effect.sync(() => {
        for (const entry of registered) globalThis.process.off(entry.signal, entry.handler)
      }),
  ).pipe(Effect.andThen(Deferred.await(stopped)))
})
