import { Effect } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import type { ReasoningEffort } from './contracts.ts'
import { type CatalogEntry, defineProvider } from './provider.ts'

export interface CompatibleOptions {
  /** Provider prefix and `matchKey`, e.g. `deepseek`. */
  readonly id: string
  /** Used when the account sets no `baseUrl`. */
  readonly baseUrl: string
  readonly catalog: ReadonlyArray<CatalogEntry>
  /** How the server takes a reasoning effort; omitted means it does not (the model decides). */
  readonly reasoning?: 'reasoning-object' | 'reasoning_effort'
  /** Extra headers on every request, for a gateway that needs a session or routing header. */
  readonly headers?: Readonly<Record<string, string>>
  /** Vision for models the catalog does not list (a local vision model). Default false. */
  readonly vision?: boolean
}

/** Unknown request properties pass through to the chat-completions body. */
const reasoningConfig = (style: CompatibleOptions['reasoning'], effort: ReasoningEffort | undefined) => {
  if (effort === undefined || style === undefined) return {}
  if (style === 'reasoning-object') return { reasoning: { effort } }
  return { reasoning_effort: effort }
}

/** Any OpenAI-compatible chat-completions server: DeepSeek, OpenRouter, a local llama.cpp or vLLM. */
export const openAiCompatibleProvider = (options: CompatibleOptions) =>
  defineProvider({
    id: options.id,
    version: '1.0.0',
    needsAccount: true,
    catalog: options.catalog,
    ...(options.vision === undefined ? {} : { vision: options.vision }),
    languageModel: call =>
      Effect.gen(function* () {
        // The provider SDK loads on the first call, not at boot (plans/03-harness.md "Performance budgets").
        const { OpenAiClient, OpenAiLanguageModel } = yield* Effect.promise(() => import('@effect/ai-openai-compat'))
        const headers = options.headers
        const client = yield* OpenAiClient.make({
          apiKey: call.apiKey,
          apiUrl: call.account?.baseUrl ?? options.baseUrl,
          ...(headers === undefined
            ? {}
            : { transformClient: (inner: HttpClient.HttpClient) => HttpClient.mapRequest(inner, HttpClientRequest.setHeaders(headers)) }),
        })
        return yield* OpenAiLanguageModel.make({
          model: call.model,
          config: { max_output_tokens: call.request.maxOutputTokens, ...reasoningConfig(options.reasoning, call.request.reasoningEffort) },
        }).pipe(Effect.provideService(OpenAiClient.OpenAiClient, client))
      }),
  })
