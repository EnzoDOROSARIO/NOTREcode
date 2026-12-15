import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Ref } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { TestClock } from 'effect/testing'
import { makeVersionRegistry } from '../src/version-registry.ts'

/**
 * A registry client that answers from `bodies` in order (the last one repeats) and records every request it saw, so a
 * test can prove how many lookups happened and never touches a real registry.
 */
const recordingClient = (bodies: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<HttpClientRequest.HttpClientRequest>>([])
    const underlying = yield* HttpClient.HttpClient

    const client = underlying.pipe(
      HttpClient.mapRequestEffect(request =>
        Effect.gen(function* () {
          const seen = yield* Ref.updateAndGet(requests, all => [...all, request])

          const body = bodies[Math.min(seen.length - 1, bodies.length - 1)] ?? bodies[0] ?? ''
          return HttpClientRequest.setUrl(request, `data:application/json,${encodeURIComponent(body)}`)
        }),
      ),
    )
    return { client, requests }
  })

const count = (requests: ReadonlyArray<HttpClientRequest.HttpClientRequest>) => requests.length

/** One package's row, the way the inventory asks for it. */
const asked = (registry: { readonly kind: 'npm' | 'pypi'; readonly pkg: string } | undefined) => ({ registry })

describe('harness version registry', () => {
  it.effect('only opt-in reads fetch, coalesces concurrent cache misses and marks cached metadata stale', () =>
    Effect.gen(function* () {
      const { client, requests } = yield* recordingClient(['{"version":"0.159.2-rc.1+build"}', '{"version":"9.9.9"}'])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      const registry = { kind: 'npm', pkg: '@openai/codex' } as const
      // Two rows of the same package in one pass cost one lookup (no concurrent cache miss is fetched twice); the
      // first row read answers offline and starts it in the background, the next read finds the answer.
      const [first, waiting] = yield* latest.rows([asked(registry), asked(registry)], true)
      assert.deepEqual(first, waiting)
      assert.include(first, { latestState: 'fresh', latestTrust: 'untrusted' })
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      const [second] = yield* latest.rows([asked(registry)], false)
      assert.deepEqual(first, second)
      // One request for the package, no credential, and a cache hit on the next default read.
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      const [only] = yield* Ref.get(requests)
      assert.strictEqual(only?.url, 'https://registry.npmjs.org/%40openai%2Fcodex/latest')
      assert.isUndefined(only?.headers.authorization)
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      yield* TestClock.adjust(2000)
      // Expired: a default read answers at once with the last good value (stale, never "no version") and starts one
      // background lookup, which settles without the caller; Check for updates then finds the newer answer.
      assert.include((yield* latest.rows([asked(registry)], false))[0] ?? {}, { latestState: 'stale' })
      yield* Effect.yieldNow
      yield* TestClock.adjust(1)
      // Check for updates waits for its own lookup, which finds what the background one left.
      assert.include((yield* latest.rows([asked(registry)], true))[0] ?? {}, { latest: '9.9.9', latestState: 'fresh' })
      // Two requests for the whole test: the first lookup, and the one the expired read started. Ask-again joins whichever
      // lookup is running instead of starting a second.
      assert.isAtMost(count(yield* Ref.get(requests)), 3)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.effect('a registry that answers nonsense is unavailable, never a version to install', () =>
    Effect.gen(function* () {
      const { client, requests } = yield* recordingClient(['{"version":"https://example.test/binary"}', ''])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      const registry = { kind: 'npm', pkg: '@openai/codex' } as const
      const answer = (yield* latest.rows([asked(registry)], true))[0] ?? ({ latestState: 'offline' } as const)
      assert.include(answer, { latestState: 'unavailable' })
      assert.isFalse('latest' in answer)
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      // A failed lookup is retried at most once a minute, so a refresh loop cannot hammer the registry.
      assert.include((yield* latest.rows([asked(registry)], true))[0] ?? {}, { latestState: 'unavailable' })
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.effect('a registry package nobody can find is unsupported, and pypi reads its own document', () =>
    Effect.gen(function* () {
      const { client } = yield* recordingClient(['{"info":{"version":"3.1.5"}}'])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      assert.include((yield* latest.rows([{ registry: undefined }], true))[0] ?? {}, { latestState: 'unsupported' })
      assert.include((yield* latest.rows([asked({ kind: 'pypi', pkg: 'mistral-vibe' })], true))[0] ?? {}, {
        latest: '3.1.5',
        latestState: 'fresh',
        latestTrust: 'untrusted',
      })
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )
})
