// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make takes the node:http server factory; no factory-free variant exists in @effect/platform-node 4.1.5
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect } from 'effect'
import { HttpServer } from 'effect/http'
import { makeTransportApp, type TransportOptions } from './server.ts'

export interface RunningServer {
  /** `http://host:port`, for `POST /invoke/<id>`. */
  readonly url: string
  /** `ws://host:port`, for `connect`. */
  readonly wsUrl: string
}

/** Binds the transport on Node. Listens on 127.0.0.1 and a free port unless told otherwise; closing the scope stops it. */
export const serve = Effect.fn('transport serve')(function* (
  options: TransportOptions & { readonly port?: number | undefined; readonly host?: string | undefined },
) {
  const app = yield* makeTransportApp(options)
  // Without client tracking the lazily created WebSocketServer closes at once; with it, its release (registered at the first
  // upgrade, so it runs before the serve finalizer that closes upgraded sockets) waits for open connections forever.
  const server = yield* NodeHttpServer.make(createServer, { port: options.port ?? 0, host: options.host ?? '127.0.0.1', websocket: { clientTracking: false } })
  yield* server.serve(app)
  const url = HttpServer.formatAddress(server.address)
  const running: RunningServer = { url, wsUrl: url.replace(/^http/, 'ws') }
  return running
})
