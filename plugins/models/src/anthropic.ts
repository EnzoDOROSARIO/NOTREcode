import { Effect } from 'effect'
import type { Prompt } from 'effect/ai'
import type { ModelRequest, ReasoningEffort } from './contracts.ts'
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

/**
 * Two `cache_control` breakpoints when the caller asks for caching: the end of the system prompt (Anthropic caches tools,
 * then system, so this one covers the frozen prefix) and the last message (the conversation so far, read back on the next
 * step). Two of the four allowed, one TTL for both so the longer-before-shorter rule always holds.
 */
const markCacheBreakpoints = (prompt: Array<Prompt.MessageEncoded>, request: ModelRequest): Array<Prompt.MessageEncoded> => {
  if (request.cache === undefined) return prompt
  const cacheControl = request.cache.ttl === undefined ? { type: 'ephemeral' as const } : { type: 'ephemeral' as const, ttl: request.cache.ttl }
  const options = { anthropic: { cacheControl } }
  const last = prompt.length - 1
  return prompt.map((message, index) => (message.role === 'system' || index === last ? { ...message, options } : message))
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
    // Every Claude model reads images and PDFs.
    vision: true,
    preparePrompt: markCacheBreakpoints,
    languageModel: call =>
      Effect.gen(function* () {
        // The provider SDK loads on the first call, not at boot (plans/03-harness.md "Performance budgets").
        const { AnthropicClient, AnthropicLanguageModel } = yield* Effect.promise(() => import('@effect/ai-anthropic'))
        const client = yield* AnthropicClient.make({ apiKey: call.apiKey, apiUrl: call.account?.baseUrl })
        return yield* AnthropicLanguageModel.make({ model: call.model, config: requestConfig(call) }).pipe(
          Effect.provideService(AnthropicClient.AnthropicClient, client),
        )
      }),
  })
