import { Kernel, type KernelShape } from '@maocode/kernel'
import { type Authenticated, layerStaticTokens, serve } from '@maocode/transport'
import { Effect, Path, Redacted } from 'effect'
import { defaultExposure, invalidConfig, type MaocodeConfig } from './config.ts'
import { Secrets } from './secrets.ts'

/**
 * The operations a UI or CLI client needs. Internal (`runs.drive`, `runs.body`), boot-only (`runs.recover`) and
 * plugin-to-plugin (`usage.record`) operations stay local; add them to `server.expose` to serve them anyway.
 */
export const clientOperations: ReadonlyArray<string> = [
  'runtime.info',
  'threads.create',
  'threads.get',
  'threads.list',
  'threads.watch',
  'threads.rename',
  'threads.archive',
  'threads.unarchive',
  'messages.send',
  'messages.list',
  'messages.watch',
  'presence.get',
  'runs.start',
  'runs.resume',
  'runs.retry',
  'runs.pause',
  'runs.cancel',
  'runs.approve',
  'runs.reject',
  'runs.get',
  'runs.list',
  'runs.watch',
  'runs.kinds',
  'plugins.history',
  'plugins.revert',
  'plugins.outcomes',
  'usage.report',
  'decisions.recent',
]

export const exposureOf = (expose: ReadonlyArray<string>) => [...new Set(expose.flatMap(id => (id === defaultExposure ? clientOperations : [id])))]

/** Resolves every `server.tokens` reference once, at boot; a missing secret or a reused value stops the server from starting. */
const tokenTable = (config: MaocodeConfig) =>
  Effect.gen(function* () {
    const configFile = (yield* Path.Path).join(config.home, 'config.json')
    if (config.server.tokens.length === 0)
      return yield* invalidConfig({
        file: configFile,
        problem: 'server.tokens is empty, so nobody could connect',
        hint: 'Add { "token": "secret:CLI_TOKEN", "participant": { "id": "me", "kind": "human" } } under server.tokens and export MAOCODE_SECRET_CLI_TOKEN.',
      })
    const secrets = yield* Secrets
    const resolved = yield* Effect.forEach(config.server.tokens, token => Effect.map(secrets.resolve(token.token), value => ({ token, value })), {
      concurrency: 'unbounded',
    })
    const table = new Map<string, Authenticated>(
      resolved.map(entry => [Redacted.value(entry.value), { participant: entry.token.participant, scope: entry.token.scope ?? {} }]),
    )
    if (table.size < resolved.length)
      return yield* invalidConfig({
        file: configFile,
        problem: 'two server tokens resolve to the same secret value',
        hint: 'Give each participant its own secret, so a connection proves who it is.',
      })
    return table
  })

/** Binds the transport for the server profile; lives as long as the runtime's scope. */
export const startServer = Effect.fn('runtime server start')(function* (options: { readonly config: MaocodeConfig; readonly kernel: KernelShape }) {
  const tokens = yield* tokenTable(options.config)
  return yield* serve({ expose: exposureOf(options.config.server.expose), host: options.config.server.host, port: options.config.server.port }).pipe(
    Effect.provideService(Kernel, options.kernel),
    Effect.provide(layerStaticTokens(tokens)),
  )
})
