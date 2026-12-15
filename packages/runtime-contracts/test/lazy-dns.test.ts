import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Ref, Result } from 'effect'
import { Dns, NetAddress } from 'effect/net'
import { lazyDns } from '../src/lazy-dns.ts'

describe('lazyDns', () => {
  it.effect('builds the resolver on the first lookup only, so a boot that never fetches creates none', () =>
    Effect.gen(function* () {
      const builds = yield* Ref.make(0)
      const inner = Layer.effect(
        Dns.Dns,
        Effect.andThen(
          Ref.update(builds, count => count + 1),
          Effect.fromResult(Result.mapError(Dns.makeStatic({ hosts: { 'db.internal': ['10.0.0.5'] } }), error => error)).pipe(Effect.orDie),
        ),
      )
      yield* Effect.scoped(
        Effect.gen(function* () {
          const dns = yield* Dns.Dns.pipe(Effect.provide(lazyDns(() => Promise.resolve(inner))))
          assert.strictEqual(yield* Ref.get(builds), 0, 'building the layer creates no resolver')
          const first = yield* dns.lookup('db.internal')
          const second = yield* dns.lookup('db.internal', { family: 'IPv4' })
          assert.deepStrictEqual(first.map(NetAddress.formatIp), ['10.0.0.5'])
          assert.deepStrictEqual(second.map(NetAddress.formatIp), ['10.0.0.5'])
          assert.strictEqual(yield* Ref.get(builds), 1, 'the resolver is built once and reused')
          const missing = yield* Effect.flip(dns.lookup('elsewhere.internal'))
          assert.strictEqual(missing.reason, 'NotFound')
        }),
      )
    }),
  )
})
