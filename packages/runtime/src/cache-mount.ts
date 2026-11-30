import type { KernelShape } from '@maocode/kernel'
import { cacheWriteTokenMissing } from '@maocode/cache/settings'
import { Effect, type Schema } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { MountedRoute } from './server.ts'

/**
 * `GET`/`HEAD`/`PUT /v8/artifacts/<key>`: the R2 Worker's wire API served from this installation's own cache
 * (`cache.get`/`cache.put`, the `cache` built-in), so a machine on the tailnet with no R2 credentials reads and writes
 * the same entries. Turborepo's protocol is the contract, so the Worker in `deploy/` and this mount answer it
 * identically: `tooling/cache`'s one `httpStore` talks to either without knowing which.
 *
 * Mounts bypass the transport's token table, so this route carries its own pair, resolved from `secret:` aliases by the
 * caller (`cache-tokens.ts`) and compared here: a write needs the write token, a read needs the read token when one is
 * configured (the plan's "everyone reads; only enrolled writers write"). The values never appear in a response or a log.
 */

const prefix = '/v8/artifacts/'

/** The same shape the `cache` plugin's contracts accept: a hash or a task name, never a path. */
const keyPattern = /^[A-Za-z0-9._-]{1,200}$/u

const json = (status: number, body: Schema.Json, headers: Readonly<Record<string, string>> = {}) =>
  HttpServerResponse.text(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** The key a request names, or `undefined` when the path is not one this API serves (`/`, `.` and `..` included). */
const artifactKeyOf = (url: string): string | undefined => {
  const path = new URL(url, 'http://cache.local').pathname
  if (!path.startsWith(prefix)) return undefined
  const key = path.slice(prefix.length)
  if (!keyPattern.test(key) || key === '.' || key === '..') return undefined
  return key
}

const encoder = new TextEncoder()

/** An `InvalidInput` answer carries its recovery hint when it has one. */
const withHint = (error: { readonly message: string; readonly hint?: string | undefined }): Schema.Json =>
  error.hint === undefined ? { error: error.message } : { error: error.message, hint: error.hint }

/** Length-checked, accumulate-XOR comparison: a wrong token costs the same as a right one whatever it shares. */
const sameToken = (input: { readonly presented: string; readonly expected: string }): boolean => {
  if (input.expected === '') return false
  const left = encoder.encode(input.presented)
  const right = encoder.encode(input.expected)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return difference === 0
}

export interface CacheRouteOptions {
  readonly kernel: KernelShape
  /** When set, `GET`/`HEAD` needs it. Unset leaves reads open: an entry holds a verdict and a log tail, no secret. */
  readonly readToken?: string | undefined
  /** When set, `PUT` needs it; unset refuses every write (`500`, not a silent open cache). */
  readonly writeToken?: string | undefined
}

/**
 * The mount. Every answer is a status the client can act on: 401 for a missing or wrong token, 404 for a miss (a cache
 * miss is a normal answer, not an error), 413 for an entry over the installation's bound, 405 for a method this API has
 * no meaning for.
 */
export const cacheRoute = (options: CacheRouteOptions): MountedRoute => ({
  prefix,
  app: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const key = artifactKeyOf(request.url)
    if (key === undefined) return json(404, { error: 'GET, HEAD or PUT /v8/artifacts/<hash>' })
    const header = request.headers.authorization ?? ''
    const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
    const mayRead =
      options.readToken === undefined
        ? true
        : sameToken({ presented, expected: options.readToken }) || sameToken({ presented, expected: options.writeToken ?? '' })
    switch (request.method) {
      case 'GET':
      case 'HEAD': {
        if (!mayRead) return json(401, { error: 'a bearer read token is required (Authorization: Bearer <read token>)' })
        const entry: unknown = yield* options.kernel.invokeEncoded('cache.get', { key })
        const body = entry !== null && typeof entry === 'object' && 'body' in entry && typeof entry.body === 'string' ? entry.body : undefined
        if (body === undefined) return json(404, { error: 'no cached entry for this key; run the task to earn one' })
        // The stored document is the writer's own JSON: served verbatim, because a signature covers these exact bytes.
        const headers = {
          'content-type': 'application/json',
          'content-length': String(encoder.encode(body).length),
          'cache-control': 'private, max-age=31536000, immutable',
        }
        return request.method === 'HEAD' ? HttpServerResponse.empty({ status: 200, headers }) : HttpServerResponse.text(body, { status: 200, headers })
      }
      case 'PUT': {
        // No fallback to the owner credential: an installation with no write token refuses writes and names the fix.
        if (options.writeToken === undefined) return json(500, cacheWriteTokenMissing)
        if (!sameToken({ presented, expected: options.writeToken }))
          return json(401, { error: 'a bearer write token is required (Authorization: Bearer <write token>)' })
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
        if (body === '') return json(400, { error: 'PUT needs a body: the JSON entry for this key' })
        return yield* options.kernel.invokeEncoded('cache.put', { key, body }).pipe(
          Effect.as(json(200, { key })),
          Effect.catch(error =>
            Effect.succeed(
              error._tag === 'InvalidInput' ? json(413, withHint(error)) : json(500, { error: `the cache could not store this entry (${error._tag})` }),
            ),
          ),
        )
      }
      default:
        return json(405, { error: `${request.method} is not how the cache is written: use GET, HEAD or PUT` }, { allow: 'GET, HEAD, PUT' })
    }
  }),
})
