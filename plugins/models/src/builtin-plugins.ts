import { type Plugin, provideSetup } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Layer } from 'effect'
import type { ModelsEntryConfig } from './builtin.ts'
import { ModelsConfig } from './config.ts'
import { modelsPlugins } from './providers.ts'
import { offlineModels, scriptedModels } from './scripted.ts'
import { entries as catalogRows } from './exposures.ts'
import { ScriptedScript } from './settings.ts'

/** The fetch client, imported only when a provider sets up: a command that never builds one never loads it. */
const fetchClient = Layer.unwrap(Effect.promise(() => import('effect/http/FetchHttpClient')).pipe(Effect.map(module => module.layer)))

/**
 * The harness catalog's models rows ride on a plugin's setup, contributed here rather than from `models-plugin.ts`: this
 * entry is loaded lazily, so the plugin module every models test loads never pulls the exposure contract in (G15).
 */
const withCatalog = (plugin: Plugin<never>): Plugin<never> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.map(plugin.setup, contributions => [
    ...contributions,
    whenLoaded(exposeTools({ name: 'models-catalog', defaults: true, entries: catalogRows })),
  ]),
})

/** The `models` entry's plugins: the providers, and the scripted and offline models when the config asks for them. */
export const modelsEntryPlugins = (config: ModelsEntryConfig) => {
  const { scripted, offline, ...settings } = config
  const [first, ...rest] = modelsPlugins(settings, fetchClient)
  return [
    ...(first === undefined ? [] : [withCatalog(first)]),
    ...rest,
    ...(scripted === undefined
      ? []
      : [
          // The same settings the real providers read, so `models.prices` prices a scripted model too.
          provideSetup(
            scriptedModels(
              scripted.models === undefined
                ? { turns: ScriptedScript.steps(scripted.turns) }
                : { turns: ScriptedScript.steps(scripted.turns), models: scripted.models },
            ),
            Layer.succeed(ModelsConfig, settings),
          ),
        ]),
    ...(offline === true ? [offlineModels()] : []),
  ]
}
