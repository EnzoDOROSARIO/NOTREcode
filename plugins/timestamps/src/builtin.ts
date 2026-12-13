import { TimestampsOptions } from './settings.ts'

/**
 * The `timestamps` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`).
 * On by default: it adds no operation and no table, only the time beside each timeline row, read from what the page
 * already holds.
 */
export const timestampsBuiltin = {
  id: 'timestamps',
  description: 'The time of every message, tool call and turn in the thread timeline: absolute, relative or off.',
  enabledByDefault: true,
  config: TimestampsOptions,
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'Timestamps' },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async (config: TimestampsOptions) => {
    const { timestampsPlugin } = await import('./index.ts')
    return [timestampsPlugin(config)]
  },
}
