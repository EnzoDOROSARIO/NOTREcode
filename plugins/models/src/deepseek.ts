import { openAiCompatibleProvider } from './openai-compatible.ts'
import { type CatalogEntry, dollarsPerMillion } from './provider.ts'

/**
 * `deepseek/<model>`. Defaults as published at the time of writing; override with `models.prices`.
 *
 * The peak rates from https://api-docs.deepseek.com/quick_start/pricing/ (read 2026-11-29): `deepseek-flash` $0.30 in /
 * $1.20 out / $0.006 cached per million tokens, `deepseek-v4-pro` $1.32 / $3.96 / $0.044. Off-peak is half; the peak rate
 * is the one a run is costed at until the owner picks a rule. `deepseek-chat` and `deepseek-reasoner` are the legacy ids
 * DeepSeek still serves, at their own rates. `deepseek-v4.1-flash` is the gateway's (OpenCode Go, OpenRouter) name, never
 * this API's.
 */
export const deepseekProvider = (options: { readonly catalog?: ReadonlyArray<CatalogEntry> } = {}) =>
  openAiCompatibleProvider({
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    // The platform's own `GET /models` lists every model the key can call.
    completeList: true,
    catalog: options.catalog ?? [
      { name: 'deepseek-flash', price: dollarsPerMillion(0.3, 1.2, 0.006), vision: true },
      { name: 'deepseek-v4-pro', price: dollarsPerMillion(1.32, 3.96, 0.044) },
      { name: 'deepseek-chat', price: dollarsPerMillion(0.28, 0.42, 0.028) },
      { name: 'deepseek-reasoner', price: dollarsPerMillion(0.28, 0.42, 0.028) },
    ],
  })
