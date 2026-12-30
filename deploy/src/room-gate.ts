import type { RateLimit } from '@cloudflare/workers-types'
import { Throttle } from '@notrecode/work-service/throttle'

/**
 * The per-address limit in front of a relay room (`/v1/rendezvous/<id>`): the same throttle the work service puts in front
 * of its objects, counted by the caller's address (IPv6 by its /64). A caller over its minute gets one 429 and the room is
 * never reached; a request with no address, or a deployment with no limiter bound, is let through uncounted.
 */
export const roomGate = async (
  request: { readonly headers: { get(name: string): string | null } },
  limiter: Pick<RateLimit, 'limit'> | undefined,
): Promise<Response | undefined> => {
  if (!(await Throttle.spent(limiter, Throttle.addressOf(request)))) return undefined

  return new Response(JSON.stringify({ message: 'Too many connections from this address.', hint: 'Wait a minute, then pair again.' }), {
    status: 429,
    headers: { 'content-type': 'application/json' },
  })
}
