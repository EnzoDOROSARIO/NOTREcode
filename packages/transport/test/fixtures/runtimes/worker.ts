import { Effect } from 'effect'
import { makeRuntimeApp, type RuntimeApp } from './app.ts'
import { runtimeSocket } from './socket.ts'

// workerd's globals, typed by hand: `@cloudflare/workers-types` is not a dependency of this package, and a `declare`
// emits nothing, so the bundle imports nothing for the runtime it runs on.
interface WorkerdWebSocket {
  readonly accept: () => void
  readonly send: (text: string) => void
  readonly close: (code?: number, reason?: string) => void
  readonly addEventListener: (
    type: 'message' | 'close',
    listener: (event: { readonly data?: unknown; readonly code?: number; readonly reason?: string }) => void,
  ) => void
}

/**
 * The 101 answer workerd understands: `new Response(null, { status: 101, webSocket })`. Held in a variable first, so the
 * extra `webSocket` member is the runtime's own contract and needs no cast (an object literal would be excess-checked).
 */
const upgradeInit = (pair: WorkerdWebSocket): ResponseInit & { readonly webSocket: WorkerdWebSocket } => ({ status: 101, webSocket: pair })

declare const WebSocketPair: { new (): { readonly 0: WorkerdWebSocket; readonly 1: WorkerdWebSocket } }

// Built on the first request, not while the module evaluates: workerd finishes evaluating a module before it runs
// anything the kernel forks, so a top-level await on the app would never settle.
let building: Promise<RuntimeApp> | undefined
const running = (): Promise<RuntimeApp> => (building ??= Effect.runPromise(makeRuntimeApp({ runtime: 'workerd' })))

let served = 0

/**
 * The transport app as a Worker: `makeTransportApp` for `POST /invoke/<id>`, and for an upgrade the Worker's own
 * `WebSocketPair`, whose server side feeds `serveSocket` — a web-standard handler has no upgrade of its own.
 */
export default {
  fetch: async (request: Request): Promise<Response> => {
    const app = await running()
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return app.handler(request)
    const pair = new WebSocketPair()
    pair[1].accept()
    const bridge = Effect.runSync(runtimeSocket({ send: text => pair[1].send(text), close: (code, reason) => pair[1].close(code, reason) }))
    pair[1].addEventListener('message', event => bridge.receive(String(event.data)))
    pair[1].addEventListener('close', event => bridge.shut(event.code ?? 1000, event.reason ?? ''))
    void app.serve({ socket: bridge.socket, connectionId: `workerd${++served}` }).catch(error => console.error('serve failed', error))
    return new Response(null, upgradeInit(pair[0]))
  },
}
