import { Effect } from 'effect'
import { type CatalogEntry, defineProvider, dollarsPerMillion } from './provider.ts'

/** Defaults as published at the time of writing; override with `models.prices`. */
const catalog: ReadonlyArray<CatalogEntry> = [
  { name: 'gpt-5', price: dollarsPerMillion(1.25, 10, 0.125) },
  { name: 'gpt-5-mini', price: dollarsPerMillion(0.25, 2, 0.025) },
  { name: 'gpt-5-codex', price: dollarsPerMillion(1.25, 10, 0.125) },
]

/** `openai/<model>` over the Responses API. */
export const openAiProvider = (options: { readonly catalog?: ReadonlyArray<CatalogEntry> } = {}) =>
  defineProvider({
    id: 'openai',
    version: '1.0.0',
    needsAccount: true,
    catalog: options.catalog ?? catalog,
    // GPT-5 models read images and PDFs.
    vision: true,
    languageModel: call =>
      Effect.gen(function* () {
        // The provider SDK loads on the first call, not at boot (plans/03-harness.md "Performance budgets").
        const { OpenAiClient, OpenAiLanguageModel } = yield* Effect.promise(() => import('@effect/ai-openai'))
        const client = yield* OpenAiClient.make({ apiKey: call.apiKey, apiUrl: call.account?.baseUrl })
        const effort = call.request.reasoningEffort
        // OpenAI caches stable prefixes on its own; the key routes one conversation's calls to the same cache.
        const cacheKey = call.request.cache?.key
        return yield* OpenAiLanguageModel.make({
          model: call.model,
          config: {
            max_output_tokens: call.request.maxOutputTokens,
            reasoning: effort === undefined ? undefined : { effort },
            ...(cacheKey === undefined ? {} : { prompt_cache_key: cacheKey }),
          },
        }).pipe(Effect.provideService(OpenAiClient.OpenAiClient, client))
      }),
  })
