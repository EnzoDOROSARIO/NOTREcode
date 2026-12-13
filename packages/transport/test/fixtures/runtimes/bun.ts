import { Effect } from 'effect'
import { makeRuntimeApp } from './app.ts'
import { type RuntimeSocket, runtimeSocket } from './socket.ts'

// Bun's globals, typed by hand: `bun-types` is not installed, and a `declare` emits nothing, so the fixture imports
// nothing for the runtime it runs on.
interface BunServerWebSocket {
  readonly send: (text: string) => void
  readonly close: (code?: number, reason?: string) => void
}

interface BunServer {
  readonly url: URL
}

declare const Bun: {
  readonly serve: (options: {
    readonly port: number
    readonly fetch: (request: Request, server: { readonly upgrade: (request: Request) => boolean }) => Promise<Response | undefined> | Response | undefined
    readonly websocket: {
      readonly open: (socket: BunServerWebSocket) => void
      readonly message: (socket: BunServerWebSocket, message: string | Uint8Array) => void
      readonly close: (socket: BunServerWebSocket, code: number, reason: string) => void
    }
  }) => BunServer
}

const app = await Effect.runPromise(makeRuntimeApp({ runtime: 'bun' }))

const connections = new Map<BunServerWebSocket, RuntimeSocket>()
let served = 0
const decoder = new TextDecoder()

/**
 * One connection: the bridge is built synchronously (it only makes a queue), because Bun delivers the client's `Hello`
 * as soon as the socket opens, before any promise would resolve; the app then serves the frame protocol on it.
 */
const opened = (raw: BunServerWebSocket) => {
  const bridge = Effect.runSync(runtimeSocket({ send: text => raw.send(text), close: (code, reason) => raw.close(code, reason) }))
  connections.set(raw, bridge)
  void app.serve({ socket: bridge.socket, connectionId: `bun${++served}` }).catch(error => console.error('serve failed', error))
}

const server = Bun.serve({
  port: 0,
  fetch: (request, srv) =>
    request.headers.get('upgrade')?.toLowerCase() === 'websocket'
      ? srv.upgrade(request)
        ? undefined
        : new Response('upgrade refused', { status: 400 })
      : app.handler(request),
  websocket: {
    open: socket => opened(socket),
    message: (socket, message: string | Uint8Array) => connections.get(socket)?.receive(typeof message === 'string' ? message : decoder.decode(message)),
    close: (socket, code, reason) => {
      connections.get(socket)?.shut(code, reason)
      connections.delete(socket)
    },
  },
})

// The address the test dials: one JSON line, so it can be read off the child's output as the signal that Bun is up.
console.log(JSON.stringify({ url: server.url.origin }))
