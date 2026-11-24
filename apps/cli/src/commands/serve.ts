import { Runtime } from '@maocode/runtime'
import { Deferred, Effect, Option } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Resolves on SIGINT or SIGTERM, so the server closes its scope and the process exits cleanly. */
const whenStopped = Effect.gen(function* () {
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

export interface ServeOptions {
  readonly port: number | undefined
}

/**
 * Prints the address and stays up, hot-reloading plugin files as `plugins.load` says (default `watch`). Always the runtime's server profile: `server.host` / `server.port` from config, or
 * `--port` through the profile's `server` override, so the exposure list and token resolution have one owner.
 */
export const runServe = (options: ServeOptions) =>
  withCliRuntime(
    () =>
      Effect.gen(function* () {
        const out = yield* Output
        const runtime = yield* Runtime
        const running = Option.getOrNull(runtime.server)
        if (running === null)
          return yield* cliErrors.failure(
            'the server profile did not bind an address',
            'Set server.port in ~/.maocode/config.json, or pass --port to bind another port.',
          )
        yield* out.line(running.url)
        yield* out.line(running.wsUrl)
        return yield* Effect.scoped(whenStopped)
      }),
    { mode: 'server', pluginLoad: 'config', ...(options.port === undefined ? {} : { server: { port: options.port } }) },
  )
