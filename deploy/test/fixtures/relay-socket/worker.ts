import type { DurableObjectState, MessageEvent as WorkerMessageEvent, Response as WorkerResponse } from '@cloudflare/workers-types'
import { RelayRoom } from '../../../src/relay-object.ts'

export { RelayRoom }

// workerd globals, typed by @cloudflare/workers-types; `declare` emits nothing, so the bundle imports nothing for them.
declare const Response: typeof WorkerResponse

/** The room this proof dials: a rendezvous id is 16 to 64 characters of letters, digits, `_` or `-`. */
const rendezvous = 'socket-proof-room-1'

interface Namespace {
  getByName(name: string): { fetch(request: Request): Promise<WorkerResponse> }
}

export interface SocketEnv {
  /** The room's namespace, as a deployment binds it. */
  readonly RELAY: Namespace
  readonly SOCKET: Namespace
  readonly NOTRECODE_TOKEN: string
}

/** What the object saw on the room's socket, as JSON, so a test can read it without a socket of its own. */
interface Probe {
  readonly status: number
  readonly frames: ReadonlyArray<string>
}

/**
 * The installation side of a pairing handshake, reduced to its first move: a Durable Object opens a socket to its own
 * rendezvous through the `RELAY` binding, takes the room's first frame, and closes. It proves the piece the design rests
 * on — an object can dial its own room inside workerd, and the room answers — before any pairing method is built on it.
 */
export class SocketObject {
  readonly #env: SocketEnv

  constructor(_state: DurableObjectState, env: SocketEnv) {
    this.#env = env
  }

  async fetch(request: Request): Promise<WorkerResponse> {
    if (new URL(request.url).pathname !== '/probe') return new Response('not found', { status: 404 })
    const room = this.#env.RELAY.getByName(rendezvous)
    const upgraded = await room.fetch(new Request(`https://relay.internal/v1/rendezvous/${rendezvous}?role=host`, { headers: { Upgrade: 'websocket' } }))
    const socket = upgraded.webSocket
    if (upgraded.status !== 101 || socket === null || socket === undefined) return Response.json({ status: upgraded.status, frames: [] } satisfies Probe)
    socket.accept()
    const frame = await new Promise<string>(resolve => {
      // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the room answers on its own clock and this object signals nothing; the bound ends a socket that never speaks
      const timer = setTimeout(() => resolve(''), 5_000)
      socket.addEventListener('message', (event: WorkerMessageEvent) => {
        clearTimeout(timer)
        resolve(typeof event.data === 'string' ? event.data : '')
      })
      socket.addEventListener('close', () => {
        clearTimeout(timer)
        resolve('')
      })
    })
    socket.close()
    return Response.json({ status: upgraded.status, frames: frame === '' ? [] : [frame] } satisfies Probe)
  }
}

export default {
  fetch: (request: Request, env: SocketEnv): Promise<WorkerResponse> => env.SOCKET.getByName('default').fetch(request),
}
