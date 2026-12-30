import type { Response as WorkerResponse } from '@cloudflare/workers-types'
import { RelayRoom } from '../../../src/relay-object.ts'

export { RelayRoom }
export { PairingObject } from './pairing.ts'

// workerd globals, typed by @cloudflare/workers-types; `declare` emits nothing, so the bundle imports nothing for them.
declare const Response: typeof WorkerResponse

interface Namespace {
  getByName(name: string): { fetch(request: Request): Promise<WorkerResponse> }
}

export interface RelayHostEnv {
  /** The room's namespace, as a deployment binds it. */
  readonly RELAY: Namespace
  readonly PAIRING: Namespace
}

export default {
  fetch: async (request: Request, env: RelayHostEnv): Promise<WorkerResponse> => {
    const path = new URL(request.url).pathname
    if (path === '/pair' || path === '/pair/restored') return env.PAIRING.getByName('installation').fetch(request)
    if (path === '/pair/restart') {
      try {
        await env.PAIRING.getByName('installation').fetch(request)
      } catch {
        // abort rejects the outstanding request. The test compares instance ids across the restart.
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 500 })
    }
    return new Response('not found', { status: 404 })
  },
}
