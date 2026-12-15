import { InspectOptions } from './settings.ts'

/**
 * The `inspect` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`). Off by
 * default while it is a proof of concept: it adds a page-wide Alt+click listener and three operations.
 * `notre plugins enable inspect` turns it on.
 */
export const inspectBuiltin = {
  id: 'inspect',
  description: '"Why is this here?": Alt+click any item of the page to see the plugin, contribution and config layer behind it (ui.provenance).',
  enabledByDefault: false,
  config: InspectOptions,
  manifest: {
    tags: ['ui', 'observability'] as const,
    area: 'advanced' as const,
    name: 'Inspect',
    capabilities: { operations: ['ui.provenance', 'inspect.*'] },
  },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async (config: InspectOptions) => {
    const { inspectPlugin } = await import('./index.ts')
    return [inspectPlugin(config)]
  },
}
