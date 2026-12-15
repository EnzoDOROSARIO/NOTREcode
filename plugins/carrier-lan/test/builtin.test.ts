import { assert, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { carrierLanBuiltin } from '../src/builtin.ts'

it.effect('declares the LAN carrier as opt-in and loads it only through its typed settings', () =>
  Effect.gen(function* () {
    assert.strictEqual(carrierLanBuiltin.id, 'carrier-lan')
    assert.isFalse(carrierLanBuiltin.enabledByDefault)
    assert.deepStrictEqual(carrierLanBuiltin.manifest.capabilities.permissions, ['net'])
    const config = yield* Schema.decodeUnknownEffect(carrierLanBuiltin.config)({ bindAddr: '127.0.0.1:0', dialTimeoutMs: 1500, hostnames: false })
    const plugins = yield* Effect.promise(() => carrierLanBuiltin.load(config))
    assert.deepStrictEqual(
      plugins.map(plugin => plugin.id),
      ['carrier-lan'],
    )
    const failure = yield* Effect.flip(Schema.decodeUnknownEffect(carrierLanBuiltin.config)({ dialTimeoutMs: 0 }))
    assert.strictEqual(failure._tag, 'SchemaError')
  }),
)
