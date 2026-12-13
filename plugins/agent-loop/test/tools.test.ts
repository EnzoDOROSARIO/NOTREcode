import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { layer } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { DeferredTools } from '../src/deferred.ts'
import { toolsetFor } from '../src/tools.ts'

const lookup = defineOperation({
  id: 'fixture.lookup',
  kind: 'query',
  description: 'Looks a word up.',
  input: Schema.Struct({ word: Schema.String, limit: Schema.optionalKey(Schema.Int) }),
  output: Schema.Struct({ found: Schema.Boolean }),
})

const fixture = definePlugin({
  id: 'fixture-tools',
  version: '1.0.0',
  operations: [lookup],
  setup: Effect.succeed([contribute(lookup).impl({ name: 'fixed', run: () => Effect.succeed({ found: true }) })]),
})

describe('toolsetFor', () => {
  it.effect('builds a tool spec once per operation, not once per model call', () =>
    Effect.gen(function* () {
      const first = yield* toolsetFor([lookup.id])
      const second = yield* toolsetFor([lookup.id])
      assert.strictEqual(first.specs.length, 1)
      assert.strictEqual(second.specs[0], first.specs[0])
      assert.deepStrictEqual(first.specs[0]?.parameters.required, ['word'])
    }).pipe(Effect.provide(layer([fixture]))),
  )

  it.effect('estimates the same tokens as serializing the specs', () =>
    Effect.gen(function* () {
      const toolset = yield* toolsetFor([lookup.id])
      const specs = [...toolset.specs, ...toolset.specs, { name: 'other', parameters: { type: 'object' } }]
      assert.strictEqual(DeferredTools.estimateTokens(specs), Math.ceil(JSON.stringify(specs).length / 4))
      assert.strictEqual(DeferredTools.estimateTokens([]), 0)
    }).pipe(Effect.provide(layer([fixture]))),
  )
})
