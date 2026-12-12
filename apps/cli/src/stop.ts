import { Host } from '@notrecode/host'
import { Effect, Stream } from 'effect'

/** Resolves on SIGINT or SIGTERM, so a long-running command closes its scope and the process exits cleanly. */
export const whenStopped = Effect.gen(function* () {
  const host = yield* Host
  yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(Stream.runHead)
})
