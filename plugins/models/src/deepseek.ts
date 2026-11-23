import { openAiCompatibleProvider } from './openai-compatible.ts'
import { type CatalogEntry, dollarsPerMillion } from './provider.ts'

/** `deepseek/<model>`. Defaults as published at the time of writing; override with `models.prices`. */
export const deepseekProvider = (options: { readonly catalog?: ReadonlyArray<CatalogEntry> } = {}) =>
  openAiCompatibleProvider({
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    catalog: options.catalog ?? [
      { name: 'deepseek-chat', price: dollarsPerMillion(0.28, 0.42, 0.028) },
      { name: 'deepseek-reasoner', price: dollarsPerMillion(0.28, 0.42, 0.028) },
    ],
  })
