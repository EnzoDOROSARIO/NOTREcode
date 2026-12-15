import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { anthropicProvider } from '../src/anthropic.ts'
import { modelsLimits, modelsList } from '../src/contracts.ts'
import { deepseekProvider } from '../src/deepseek.ts'
import { opencodeGoProvider } from '../src/opencode-go.ts'
import { openAiProvider } from '../src/openai.ts'
import { openRouterProvider } from '../src/openrouter.ts'
import { modelsKernel } from './harness.ts'

/**
 * Every model a shipped provider's catalog offers must reach a caller with a price and a context window, because both
 * come from the bundled catalog: the catalog rows fill `models.list` and answer `models.limits`, and `models.recommend`
 * orders the available models by price. A provider's catalog starts with its default model (the id a picker shows first
 * and `models.fallbacks` chains start from) and lists the rest as the alternatives a caller reaches when that default
 * is not wanted or fails over: a model without a price costs 0 in every usage report, and one without a context window
 * cannot be sized against a prompt. plans/17 M4: the DeepSeek catalog had no catalog entry for its own default model.
 */
const shipped = [
  ['anthropic', anthropicProvider()],
  ['openai', openAiProvider()],
  ['deepseek', deepseekProvider()],
  ['openrouter', openRouterProvider()],
  ['opencode-go', opencodeGoProvider()],
] as const

describe('the catalog prices every model a shipped provider offers', () => {
  it.effect('gives each default and fallback model an input, output and cached price and a context window', () =>
    Effect.gen(function* () {
      const missing: Array<string> = []
      for (const [provider, plugin] of shipped) {
        const kernel = yield* modelsKernel([plugin])
        const listed = yield* kernel.invoke(modelsList, { provider })
        // A provider whose catalog vanishes from the list would pass every check below by having nothing to check.
        if (listed.length === 0) missing.push(`${provider}: lists no model at all`)
        for (const model of listed) {
          const price = model.price
          if (price === null) {
            missing.push(`${model.id}: no price`)
          } else {
            if (!(price.inputPerMillion > 0)) missing.push(`${model.id}: no input price`)
            if (!(price.outputPerMillion > 0)) missing.push(`${model.id}: no output price`)
            // Every shipped provider bills cache reads at a rate of its own, so a row that drops one hides the cheaper
            // rate and costs the report at the full input price.
            if (!((price.cachedInputPerMillion ?? 0) > 0)) missing.push(`${model.id}: no cached input price`)
          }
          if (!((model.contextWindow ?? 0) > 0)) missing.push(`${model.id}: no context window`)
        }
      }
      assert.deepStrictEqual(missing, [], 'every model a shipped provider offers is priced and sized')
    }),
  )

  it.effect('prices the models the rest of the product ships as its defaults', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel(shipped.map(([, plugin]) => plugin))
      // `verification/evals/src/main.ts` runs its benchmarks on deepseek/deepseek-flash unless `--model` names another.
      // `plugins/self-improve` and `plugins/watchtower` review and summarize on deepseek/deepseek-chat by default.
      for (const id of ['deepseek/deepseek-flash', 'deepseek/deepseek-chat']) {
        const limits = yield* kernel.invoke(modelsLimits, { model: id })
        assert.isNotNull(limits, `${id}: the catalog knows its context window`)
        assert.isAbove(limits?.contextWindow ?? 0, 0, `${id}: the catalog knows its context window`)
      }
    }),
  )
})
