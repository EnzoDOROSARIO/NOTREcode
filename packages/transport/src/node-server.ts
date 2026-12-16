// The transport's node:http server factory (the host package holds the other node:* import, node:os). Every Node HTTP
// server (transport, runtime mounts, federation) binds through `makeNodeHttpServer`, so code elsewhere stays on effect/http.
// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make/layer/layerConfig all take a node:http server factory; @effect/platform-node 4.1.5 exports no factory-free variant
import { IncomingMessage, type OutgoingHttpHeader, type OutgoingHttpHeaders, Server, ServerResponse } from 'node:http'
import type * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect } from 'effect'
import { HttpServer } from 'effect/http'
import { makeTransportApp, type TransportOptions } from './server.ts'

export interface RunningServer {
  /** `http://host:port`, for `POST /invoke/<id>`. */
  readonly url: string
  /** `ws://host:port`, for `connect`. */
  readonly wsUrl: string
}

/**
 * The `ws` options every browser-facing Node listener passes: no client tracking (the connection registry owns it) and
 * `permessage-deflate` negotiated on the upgrade, so a browser's large JSON frames travel compressed with no client
 * change. Frames under 1 KiB stay text: below that the codec costs more than it saves. Every browser already offers
 * the extension; a client that does not negotiate it keeps receiving plain text.
 */
export const browserWebSocketOptions = {
  clientTracking: false,
  perMessageDeflate: { threshold: 1024 },
} satisfies NonNullable<NodeHttpServer.Options['websocket']>

/**
 * A Node `HttpServer` listening per `options`; closing the scope stops it. The platform module is imported on demand: it
 * imports the fetch client as a namespace for its test layer, so a static import here would put the fetch client in every
 * chunk that shares one with this file -- the CLI profile chunk included, which then loads it to bind nothing.
 */
export const makeNodeHttpServer = (options: NodeHttpServer.Options) =>
  Effect.flatMap(
    Effect.promise(() => import('@effect/platform-node/NodeHttpServer')),
    module => module.make(stoppableServer, options),
  )

type Connection = IncomingMessage['socket']

/**
 * A server whose stop waits only on the requests it is answering. Node's `close` ends the connections idle at that
 * moment and waits on every other one, so a client interrupted mid-call held an in-process `notre serve` for the 4 s undici
 * keeps a socket: the connections it had dialed but never sent a request on, and the keep-alive one an answer in flight
 * leaves behind. On stop, a connection that never carried a request is dropped, and an answer written once the server
 * stopped listening says `Connection: close`, so Node ends its connection as soon as it is sent.
 */
const stoppableServer = () => {
  const requested = new WeakSet<Connection>()
  const connections = new Set<Connection>()
  // Built for every request whose headers arrived, an upgrade included: a WebSocket keeps its close handshake. Every
  // argument is forwarded and the connection read back from the message: Bun's node:http builds it from a private token
  // and seven more arguments, not from the socket, and a message built from the first argument alone has no method or URL.
  class RequestedMessage extends IncomingMessage {
    constructor(...args: ConstructorParameters<typeof IncomingMessage>) {
      super(...args)
      requested.add(this.socket)
    }
  }
  class StoppingResponse<Request extends IncomingMessage = IncomingMessage> extends ServerResponse<Request> {
    override writeHead(statusCode: number, statusMessage?: string, headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]): this
    override writeHead(statusCode: number, headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]): this
    override writeHead(
      statusCode: number,
      messageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
      headers?: OutgoingHttpHeaders | OutgoingHttpHeader[],
    ): this {
      if (!server.listening) this.shouldKeepAlive = false
      return typeof messageOrHeaders === 'object' ? super.writeHead(statusCode, messageOrHeaders) : super.writeHead(statusCode, messageOrHeaders, headers)
    }
  }
  class StoppableServer extends Server {
    override close(callback?: (error?: Error) => void): this {
      super.close(callback)
      for (const connection of connections) if (!requested.has(connection)) connection.destroy()
      return this
    }
  }
  const server = new StoppableServer({ IncomingMessage: RequestedMessage, ServerResponse: StoppingResponse })
  server.on('connection', connection => {
    connections.add(connection)
    connection.once('close', () => connections.delete(connection))
  })
  return server
}

/** Binds the transport on Node. Listens on 127.0.0.1 and a free port unless told otherwise; closing the scope stops it. */
export const serve = Effect.fn('transport serve')(function* (
  options: TransportOptions & { readonly port?: number | undefined; readonly host?: string | undefined },
) {
  const app = yield* makeTransportApp(options)
  // Without client tracking the lazily created WebSocketServer closes at once; with it, its release (registered at the first
  // upgrade, so it runs before the serve finalizer that closes upgraded sockets) waits for open connections forever.
  const server = yield* makeNodeHttpServer({ port: options.port ?? 0, host: options.host ?? '127.0.0.1', websocket: browserWebSocketOptions })
  yield* server.serve(app)

  const url = HttpServer.formatAddress(server.address)
  const running: RunningServer = { url, wsUrl: url.replace(/^http/, 'ws') }
  return running
})
