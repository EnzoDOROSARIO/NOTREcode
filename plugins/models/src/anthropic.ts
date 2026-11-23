import { AnthropicClient, AnthropicLanguageModel } from '@effect/ai-anthropic'
import { Effect } from 'effect'
import type { ReasoningEffort } from './contracts.ts'
import { type CatalogEntry, defineProvider, dollarsPerMillion, type ProviderCall } from './provider.ts'

/** Thinking budget per effort; Anthropic needs `max_tokens` above the budget. */
const thinkingBudget = { low: 2_048, medium: 8_192, high: 24_576 } satisfies Record<ReasoningEffort, number>
const defaultMaxTokens = 8_192

const requestConfig = (call: ProviderCall) => {
  const effort = call.request.reasoningEffort
  if (effort === undefined) return { max_tokens: call.request.maxOutputTokens ?? defaultMaxTokens }
  const budget = thinkingBudget[effort]
  return { max_tokens: Math.max(call.request.maxOutputTokens ?? 0, budget + defaultMaxTokens), thinking: { type: 'enabled' as const, budget_tokens: budget } }
}

/** Defaults as published at the time of writing; override with `models.prices`. */
const catalog: ReadonlyArray<CatalogEntry> = [
  { name: 'claude-opus-4-5', price: dollarsPerMillion(5, 25, 0.5) },
  { name: 'claude-opus-4-1', price: dollarsPerMillion(15, 75, 1.5) },
  { name: 'claude-sonnet-4-5', price: dollarsPerMillion(3, 15, 0.3) },
  { name: 'claude-haiku-4-5', price: dollarsPerMillion(1, 5, 0.1) },
]

/** `anthropic/<model>` over the Messages API. */
export const anthropicProvider = (options: { readonly catalog?: ReadonlyArray<CatalogEntry> } = {}) =>
  defineProvider({
    id: 'anthropic',
    version: '1.0.0',
    needsAccount: true,
    catalog: options.catalog ?? catalog,
    languageModel: call =>
      Effect.gen(function* () {
        const client = yield* AnthropicClient.make({ apiKey: call.apiKey, apiUrl: call.account?.baseUrl })
        return yield* AnthropicLanguageModel.make({ model: call.model, config: requestConfig(call) }).pipe(
          Effect.provideService(AnthropicClient.AnthropicClient, client),
        )
      }),
  })
