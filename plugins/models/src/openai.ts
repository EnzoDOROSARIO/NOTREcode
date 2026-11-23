import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai'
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
    languageModel: call =>
      Effect.gen(function* () {
        const client = yield* OpenAiClient.make({ apiKey: call.apiKey, apiUrl: call.account?.baseUrl })
        const effort = call.request.reasoningEffort
        return yield* OpenAiLanguageModel.make({
          model: call.model,
          config: { max_output_tokens: call.request.maxOutputTokens, reasoning: effort === undefined ? undefined : { effort } },
        }).pipe(Effect.provideService(OpenAiClient.OpenAiClient, client))
      }),
  })
