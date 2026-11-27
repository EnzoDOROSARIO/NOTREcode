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

describe('harness version registry', () => {
  it.effect('only opt-in reads fetch, coalesces concurrent cache misses and marks cached metadata stale', () =>
    Effect.gen(function* () {
      const { client, requests } = yield* recordingClient(['{"version":"0.159.2-rc.1+build"}', '{"version":"9.9.9"}'])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      const registry = { kind: 'npm', pkg: '@openai/codex' } as const
      // The default read never spends a request, and never claims to know the latest.
      assert.include(yield* latest(registry, false), { latestState: 'offline' })
      assert.strictEqual(count(yield* Ref.get(requests)), 0)
      const [first, second] = yield* Effect.all([latest(registry, true), latest(registry, true)], { concurrency: 2 })
      assert.include(first, { latest: '0.159.2-rc.1+build', latestState: 'fresh', latestTrust: 'untrusted' })
      assert.deepEqual(first, second)
      // One request for both callers, no credential, and a cache hit on the next default read.
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      const [only] = yield* Ref.get(requests)
      assert.strictEqual(only?.url, 'https://registry.npmjs.org/%40openai%2Fcodex/latest')
      assert.isUndefined(only?.headers.authorization)
      assert.deepEqual(yield* latest(registry, false), first)
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      yield* TestClock.adjust(1001)
      // Expired: a default read says `stale` and still shows the last good value; `--refresh` asks again.
      assert.include(yield* latest(registry, false), { latest: '0.159.2-rc.1+build', latestState: 'stale' })
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      assert.include(yield* latest(registry, true), { latest: '9.9.9', latestState: 'fresh' })
      assert.strictEqual(count(yield* Ref.get(requests)), 2)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.effect('a registry that answers nonsense is unavailable, never a version to install', () =>
    Effect.gen(function* () {
      const { client, requests } = yield* recordingClient(['{"version":"https://example.test/binary"}', ''])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      const registry = { kind: 'npm', pkg: '@openai/codex' } as const
      const answer = yield* latest(registry, true)
      assert.include(answer, { latestState: 'unavailable' })
      assert.isUndefined(answer.latest)
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
      // A failed lookup is retried at most once a minute, so a refresh loop cannot hammer the registry.
      assert.include(yield* latest(registry, true), { latestState: 'unavailable' })
      assert.strictEqual(count(yield* Ref.get(requests)), 1)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.effect('a registry package nobody can find is unsupported, and pypi reads its own document', () =>
    Effect.gen(function* () {
      const { client } = yield* recordingClient(['{"info":{"version":"3.1.5"}}'])
      const latest = makeVersionRegistry({ ttlMs: 1000, timeoutMs: 1000, client: Option.some(client) })
      assert.include(yield* latest(undefined, true), { latestState: 'unsupported' })
      assert.include(yield* latest({ kind: 'pypi', pkg: 'mistral-vibe' }, true), { latest: '3.1.5', latestState: 'fresh', latestTrust: 'untrusted' })
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )
})
