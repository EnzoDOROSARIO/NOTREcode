import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { builtinPlugins } from '../src/builtins.ts'

it.effect('registers the LAN carrier as opt-in and loads it only through its typed settings', () =>
  Effect.gen(function* () {
    const entry = builtinPlugins.find(candidate => candidate.id === 'carrier-lan')
    assert.isDefined(entry)
    assert.isFalse(entry.enabledByDefault)
    assert.isUndefined(entry.enabledWhen)
    assert.deepStrictEqual(entry.manifest?.capabilities?.permissions, ['net'])
    const plugins = yield* entry.resolve({ bindAddr: '127.0.0.1:0', dialTimeoutMs: 1500, hostnames: false })
    assert.deepStrictEqual(
      plugins.map(plugin => plugin.id),
      ['carrier-lan'],
    )
    const failure = yield* Effect.flip(entry.resolve({ dialTimeoutMs: 0 }))
    assert.strictEqual(failure._tag, 'SchemaError')
  }),
)
