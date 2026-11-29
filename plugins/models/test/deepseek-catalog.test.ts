import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { modelsList } from '../src/contracts.ts'
import { deepseekProvider } from '../src/deepseek.ts'
import { modelsKernel } from './harness.ts'

/**
 * DeepSeek's own API names the two direct models `deepseek-flash` and `deepseek-v4-pro`; `deepseek-v4.1-flash` is the
 * gateway's (OpenCode Go, OpenRouter) name and is never served by `api.deepseek.com`. Prices are the published peak
 * rates (https://api-docs.deepseek.com/quick_start/pricing/, read 2026-11-29), in dollars per million tokens.
 */
describe('the DeepSeek direct catalog', () => {
  it.effect('prices deepseek-flash and deepseek-v4-pro, and marks the flash model as a vision model', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([deepseekProvider()])
      const byId = new Map((yield* kernel.invoke(modelsList, { provider: 'deepseek' })).map(model => [model.id, model]))

      assert.deepStrictEqual(byId.get('deepseek/deepseek-flash')?.price, {
        inputPerMillion: 300_000,
        outputPerMillion: 1_200_000,
        cachedInputPerMillion: 6_000,
      })
      assert.isTrue(byId.get('deepseek/deepseek-flash')?.vision, 'deepseek-flash reads images')
      assert.deepStrictEqual(byId.get('deepseek/deepseek-v4-pro')?.price, {
        inputPerMillion: 1_320_000,
        outputPerMillion: 3_960_000,
        cachedInputPerMillion: 44_000,
      })
      assert.isFalse(byId.has('deepseek/deepseek-v4.1-flash'), "the gateway's name is not DeepSeek's")
    }),
  )

  it.effect('keeps the legacy deepseek-chat and deepseek-reasoner rows', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([deepseekProvider()])
      const byId = new Map((yield* kernel.invoke(modelsList, { provider: 'deepseek' })).map(model => [model.id, model]))

      for (const id of ['deepseek/deepseek-chat', 'deepseek/deepseek-reasoner'])
        assert.deepStrictEqual(byId.get(id)?.price, { inputPerMillion: 280_000, outputPerMillion: 420_000, cachedInputPerMillion: 28_000 }, id)
    }),
  )
})
