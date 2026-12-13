import { definePlugin } from '@notrecode/kernel/plugin'
import { PluginControl, RuntimeConfig } from '@notrecode/runtime-contracts/services'
import { Effect } from 'effect'
import { ThreadsConfig, threadsOptionsOf } from './settings.ts'

/** The `threads` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). */
export const threadsBuiltin = {
  id: 'threads',
  description: 'Threads, messages and presence.',
  enabledByDefault: true,
  config: ThreadsConfig,
  threadSettings: ['autoArchive'],
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    capabilities: { operations: ['threads.*', 'messages.*', 'projects.*'] },
  },
  // Imported lazily: presence's XState machine stays out of the CLI's shared chunk.
  load: async (config: ThreadsConfig) => {
    const { makeThreadsPlugin } = await import('./plugin.ts')
    const options = threadsOptionsOf(config)
    // `projects.*` reads the installation's own participant as local, like artifacts' `path` sources.
    return [
      definePlugin({
        ...makeThreadsPlugin(options),
        setup: Effect.gen(function* () {
          const runtime = yield* RuntimeConfig
          const control = yield* PluginControl
          return yield* makeThreadsPlugin({ ...options, installation: runtime.participant, serverProject: control.project ?? undefined }).setup
        }),
      }),
    ]
  },
}
