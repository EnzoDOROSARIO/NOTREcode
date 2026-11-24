import { Kernel, type KernelShape } from '@maocode/kernel'
import { type Authenticated, layerStaticTokens, makeNodeHttpServer, makeTransportApp, type RunningServer, serve } from '@maocode/transport'
import { Effect, Path, Redacted, type Scope } from 'effect'
import { HttpServer, HttpServerRequest, type HttpServerResponse } from 'effect/http'
import { invalidConfig, type MaocodeConfig } from './config.ts'
import { exposureOf } from './exposure.ts'
import { Secrets } from './secrets.ts'

/** A peer-facing HTTP app (federation) mounted beside the transport on the same server. */
export type MountedApp = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest | Scope.Scope>

export interface MountedRoute {
  /** Requests whose path starts with this prefix go to `app`; everything else is the transport. */
  readonly prefix: string
  readonly app: MountedApp
}

export interface StartServerOptions {
  readonly config: MaocodeConfig
  readonly kernel: KernelShape
  /** Extra apps mounted on the same address (federation), path-split before the transport sees the request. */
  readonly mounts?: ReadonlyArray<MountedRoute>
  /** Operation ids a hosted plugin serves (the fleet coordinator), added to `server.expose`. */
  readonly extraExpose?: ReadonlyArray<string>
  /** Mount the MCP endpoint (`plugins.builtin.mcp.config.http`) at this path, authenticated by the same `server.tokens`. */
  readonly mcpPath?: `/${string}` | undefined
}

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

const routeOf = (routes: ReadonlyArray<MountedRoute>, transportApp: MountedApp): MountedApp =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = request.url.split('?')[0] ?? ''
    const mounted = routes.find(route => path.startsWith(route.prefix))
    return yield* mounted === undefined ? transportApp : mounted.app
  })

/**
 * Binds the transport for the server profile; lives as long as the runtime's scope. With `mounts` (federation) it binds
 * one `HttpServer` for both apps, so peers reach federation and clients reach the WebSocket transport on one port.
 */
export const startServer = Effect.fn('runtime server start')(function* (options: StartServerOptions) {
  const tokens = yield* tokenTable(options.config)
  const transport = {
    expose: exposureOf([...options.config.server.expose, ...(options.extraExpose ?? [])]),
    host: options.config.server.host,
    port: options.config.server.port,
    health: true,
  }
  const mcpPath = options.mcpPath
  const mcpMount: ReadonlyArray<MountedRoute> =
    mcpPath === undefined
      ? []
      : [
          {
            prefix: mcpPath,
            app: yield* Effect.flatMap(
              Effect.promise(() => import('@maocode/mcp')),
              mcp => mcp.makeHttpApp({ kernel: options.kernel, onBehalfOf: options.config.participant, path: mcpPath }),
            ).pipe(Effect.provide(layerStaticTokens(tokens))),
          },
        ]
  const mounts = [...(options.mounts ?? []), ...mcpMount]
  if (mounts.length === 0) return yield* serve(transport).pipe(Effect.provideService(Kernel, options.kernel), Effect.provide(layerStaticTokens(tokens)))

  const transportApp = yield* makeTransportApp(transport).pipe(Effect.provideService(Kernel, options.kernel), Effect.provide(layerStaticTokens(tokens)))
  // Without client tracking the lazily created WebSocketServer closes at once; the transport binds it on upgrade.
  const server = yield* makeNodeHttpServer({ port: transport.port, host: transport.host, websocket: { clientTracking: false } })
  yield* server.serve(routeOf(mounts, transportApp))
  const url = HttpServer.formatAddress(server.address)
  return { url, wsUrl: url.replace(/^http/, 'ws') } satisfies RunningServer
})
