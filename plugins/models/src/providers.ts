import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Effect, Layer } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'
import { anthropicProvider } from './anthropic.ts'
import { ModelCatalog } from './catalog.ts'
import { ModelsConfig } from './config.ts'
import type { ModelsSettings } from './settings.ts'
import { deepseekProvider } from './deepseek.ts'
import { mistralProvider } from './mistral.ts'
import { modelsPlugin } from './models-plugin.ts'
import { opencodeGoProvider } from './opencode-go.ts'
import { openAiCompatibleProvider } from './openai-compatible.ts'
import { openAiProvider } from './openai.ts'
import { openRouterProvider } from './openrouter.ts'

/** The providers this package ships: the catalog and the provider wiring agree on this set. */
export const knownProviderIds = ModelCatalog.knownProviderIds

/** Provides a plugin's setup with services the runtime does not own; they live and die with the plugin's generation. */
const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** One provider plugin per configured account provider, plus the providers whose catalogs show while no account exists. */
export const modelProviderPlugins = (settings: ModelsSettings, fetchClient: Layer.Layer<HttpClient>): ReadonlyArray<Plugin<never>> => {
  // A custom server has no catalog to read: each account names the models it serves, unioned per provider in first-seen
  // order. The first account's `baseUrl` wins, as before.
  const custom = new Map<string, { readonly baseUrl: string; readonly models: Set<string> }>()
  for (const account of settings.accounts ?? []) {
    if (knownProviderIds.has(account.provider)) continue
    const target = custom.get(account.provider) ?? { baseUrl: account.baseUrl ?? 'http://127.0.0.1:11434/v1', models: new Set<string>() }
    custom.set(account.provider, target)
    for (const model of account.models ?? []) target.models.add(model)
  }
  // Each provider reads `currentSettings` (ModelsConfig) in its own setup to flag a catalog entry `available`, and its
  // `prices` overrides: provide the same value the models plugin gets, or `models list` reports every model unavailable.
  return [
    anthropicProvider(),
    openAiProvider(),
    deepseekProvider(),
    mistralProvider(),
    openRouterProvider(),
    opencodeGoProvider(),
    ...[...custom].map(([id, account]) => openAiCompatibleProvider({ id, baseUrl: account.baseUrl, catalog: [...account.models].map(name => ({ name })) })),
  ].map(provider => withSetupServices<never, HttpClient | ModelsConfig>(provider, Layer.merge(fetchClient, Layer.succeed(ModelsConfig, settings))))
}

/**
 * The models plugin and every provider, wired to one settings value: `models.accounts` picks who pays, the known
 * providers keep their catalogs, and a provider this package does not know uses its account's `baseUrl`. The models
 * plugin gets the fetch client too: `models.catalog.refresh` reads models.dev with it.
 */
export const modelsPlugins = (settings: ModelsSettings, fetchClient: Layer.Layer<HttpClient>): ReadonlyArray<Plugin<never>> => [
  withSetupServices(modelsPlugin(), Layer.merge(fetchClient, Layer.succeed(ModelsConfig, settings))),
  ...modelProviderPlugins(settings, fetchClient),
]
