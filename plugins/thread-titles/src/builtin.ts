import { ThreadTitlesConfig } from './config.ts'

/**
 * The `thread-titles` built-in entry, as data (see `@notrecode/drop/builtin`): the runtime builds the registry entry from
 * it, so this module imports no runtime code. Off by default: every new thread would spend a model call on its own.
 * `notre plugins enable thread-titles`, or its switch in Settings › Plugins, turns it on.
 */
export const threadTitlesBuiltin = {
  id: 'thread-titles',
  description:
    'Generated thread titles: after a thread’s first answer, the cheapest available model names it in a few words, unless someone renamed it first. Off by default: each title spends a model call.',
  enabledByDefault: false,
  config: ThreadTitlesConfig,
  manifest: {
    tags: ['agents'] as const,
    area: 'models' as const,
    name: 'Generated titles',
    requires: { plugins: ['threads', 'models'] },
    capabilities: { operations: ['threads.suggestTitle'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: ThreadTitlesConfig) => {
    const { threadTitlesPlugin } = await import('./plugin.ts')
    return [threadTitlesPlugin(config)]
  },
}
