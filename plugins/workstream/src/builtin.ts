import { WorkstreamOptions } from './contracts.ts'

/**
 * The `workstream` built-in entry, as data (the runtime builds the registry entry from it, `builtin-entries.gen.ts`).
 * Off by default while the work files it reads are new: `mao plugins enable workstream`, or its switch in Settings ›
 * Plugins, turns it on. It spends no tokens; it reads the repository only when an operation asks.
 */
export const workstreamBuiltin = {
  id: 'workstream',
  description:
    'Workstreams, phases, plans and checklist items in markdown: a recap and a changelog computed from what landed, the check plans:check runs, and the work each thread is on as a card beside it.',
  enabledByDefault: false,
  config: WorkstreamOptions,
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    name: 'Workstreams',
    capabilities: { operations: ['workstream.*'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: WorkstreamOptions) => {
    const { workstreamPlugin } = await import('./plugin.ts')
    return [workstreamPlugin(config)]
  },
}
