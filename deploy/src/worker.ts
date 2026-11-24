import type { DurableObjectState } from '@cloudflare/workers-types'
import { makeWorkerApp, type WorkerAppOptions } from './worker-app.ts'

interface ThreadsNamespace {
  getByName(name: string): { fetch(request: Request): Promise<Response> }
}

export interface WorkerEnv {
  /** Durable Object namespace: one instance per installation, each with its own SQLite database. */
  readonly THREADS: ThreadsNamespace
  /** Durable Object namespace: one relay room per rendezvous id (`/v1/rendezvous/<id>`); stores nothing. */
  readonly RELAY?: ThreadsNamespace | undefined
  /** Bearer token every HTTP caller must present. Bind it as a secret (`secret_text`) at deploy time. */
  readonly MAOCODE_TOKEN: string
  /** Participant id stamped into writes. Default `cloudflare-worker`. */
  readonly MAOCODE_PARTICIPANT?: string | undefined
  /** Installation an unlabelled request belongs to. Default `default`. */
  readonly MAOCODE_INSTALLATION?: string | undefined
  /** `1` mounts the kernel probe at `GET /probe` for rollout checks. Anything else (the default) leaves it out. */
  readonly MAOCODE_PROBE?: string | undefined
}

type WorkerApp = ReturnType<typeof makeWorkerApp>

/**
 * One maocode kernel per Durable Object instance, storing threads in the object's own SQLite database. A plain class
 * (no `extends DurableObject`) is enough for `fetch`; RPC would need the Cloudflare base class.
 */
export class ThreadsObject {
  readonly #options: Pick<WorkerAppOptions, 'storage' | 'token' | 'participantId' | 'probe'>
  #app: WorkerApp | undefined

  constructor(state: DurableObjectState, env: WorkerEnv) {
    this.#options = {
      storage: state.storage,
      token: env.MAOCODE_TOKEN ?? '',
      participantId: env.MAOCODE_PARTICIPANT ?? 'cloudflare-worker',
      probe: env.MAOCODE_PROBE === '1',
    }
  }

  /** Built on the first request, inside the Durable Object's event context, so SQLite transactions are legal. */
  fetch(request: Request): Promise<Response> {
    this.#app ??= makeWorkerApp(this.#options)
    return this.#app.handler(request)
  }
}

const installationOf = (request: Request, env: WorkerEnv): string => request.headers.get('x-maocode-installation') ?? env.MAOCODE_INSTALLATION ?? 'default'

export { RelayRoom } from './relay-object.ts'

const rendezvousOf = (request: Request) => /^\/v1\/rendezvous\/([A-Za-z0-9_-]{16,64})$/.exec(new URL(request.url).pathname)?.[1]

/**
 * Routes `/v1/rendezvous/<id>` to that rendezvous' relay room (when the `RELAY` binding exists), and every other request
 * to its installation's Durable Object; auth happens inside, per request.
 */
export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> => {
    const rendezvous = rendezvousOf(request)
    if (rendezvous !== undefined && env.RELAY !== undefined) return env.RELAY.getByName(rendezvous).fetch(request)
    return env.THREADS.getByName(installationOf(request, env)).fetch(request)
  },
}
