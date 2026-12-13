import { provideSetup } from '@notrecode/kernel/plugin'
import { Effect, Layer } from 'effect'
import type { ModelsEntryConfig } from './builtin.ts'
import { ModelsConfig } from './config.ts'
import { modelsPlugins } from './providers.ts'
import { offlineModels, scriptedModels } from './scripted.ts'
import { ScriptedScript } from './settings.ts'

/** The fetch client, imported only when a provider sets up: a command that never builds one never loads it. */
const fetchClient = Layer.unwrap(Effect.promise(() => import('effect/http/FetchHttpClient')).pipe(Effect.map(module => module.layer)))

/** The `models` entry's plugins: the providers, and the scripted and offline models when the config asks for them. */
export const modelsEntryPlugins = (config: ModelsEntryConfig) => {
  const { scripted, offline, ...settings } = config
  return [
    ...modelsPlugins(settings, fetchClient),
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
