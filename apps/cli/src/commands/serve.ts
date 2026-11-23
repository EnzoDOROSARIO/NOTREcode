import { Kernel } from '@maocode/kernel'
import { Runtime, Secrets } from '@maocode/runtime'
import { layerStaticTokens, serve } from '@maocode/transport'
import { Deferred, Effect, Option, Redacted } from 'effect'
import { cliErrors } from '../errors.ts'
import { exposureOf } from '../exposure.ts'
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

/** Resolves `server.tokens` references once, so the transport layer holds values and never a reference. */
const tokenTable = Effect.gen(function* () {
  const runtime = yield* Runtime
  const secrets = yield* Secrets
  const tokens = runtime.config.server.tokens
  if (tokens.length === 0)
    return yield* cliErrors.failure(
      'server.tokens is empty, so nobody could connect',
      'Add {"token": "secret:CLI_TOKEN", "participant": {"id": "me", "kind": "human"}} under server.tokens in ~/.maocode/config.json and export MAOCODE_SECRET_CLI_TOKEN.',
    )
  const resolved = yield* Effect.forEach(tokens, token =>
    Effect.map(secrets.resolve(token.token), value => [Redacted.value(value), { participant: token.participant, scope: token.scope ?? {} }] as const),
  )
  return new Map(resolved)
})

export interface ServeOptions {
  readonly port: number | undefined
}

/**
 * Prints the address and stays up. Without `--port` this is the runtime's server profile (config `server.host`/`port`).
 * `--port` binds the same transport here, because `ProfileOptions` has no port override — the one place the CLI wires
 * the transport itself (see `exposure.ts`).
 */
export const runServe = (options: ServeOptions) =>
  withCliRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        const out = yield* Output
        if (options.port === undefined) {
          const running = Option.getOrNull(runtime.server)
          if (running === null)
            return yield* cliErrors.failure(
              'the server profile did not bind an address',
              'Set server.port in ~/.maocode/config.json, or pass --port to bind here.',
            )
          yield* out.line(running.url)
          yield* out.line(running.wsUrl)
          return yield* Effect.scoped(whenStopped)
        }
        const table = yield* tokenTable.pipe(Effect.mapError(cliErrors.renderError))
        // The scope holds the socket for as long as the command runs; printing happens before it parks.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const running = yield* serve({
              expose: exposureOf(runtime.config.server.expose),
              host: runtime.config.server.host,
              port: options.port,
            }).pipe(Effect.provide(layerStaticTokens(table)), Effect.provideService(Kernel, kernel), Effect.mapError(cliErrors.renderError))
            yield* out.line(running.url)
            yield* out.line(running.wsUrl)
            yield* whenStopped
          }),
        )
      }),
    { mode: options.port === undefined ? 'server' : 'local', pluginLoad: 'once' },
  )
