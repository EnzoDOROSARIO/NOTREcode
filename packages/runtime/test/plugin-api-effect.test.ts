import { assert, describe, it } from '@effect/vitest'
import * as effect from 'effect'
import { Effect } from 'effect'
import * as provided from '../src/plugin-api-effect.ts'

/**
 * A plugin file's `import { … } from 'effect'` resolves through `plugin-api-effect.ts`: the shim beside the plugin
 * re-exports each name from it, so the names here must be exactly what `effect` exports. A hand-kept list goes stale on an
 * effect upgrade; this fails first, before a plugin does at load time.
 */
describe('the effect surface a plugin file imports', () => {
  it.effect('is exactly what effect itself exports', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(Object.keys(provided).sort(), Object.keys(effect).sort())
    }),
  )
})
