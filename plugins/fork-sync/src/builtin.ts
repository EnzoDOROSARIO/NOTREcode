import { ForkSyncOptions } from './settings.ts'

/**
 * The `fork-sync` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`).
 * On, but inert where notrecode runs from no checkout: nothing polls, its reads run when a page or a person asks, and only
 * a person's request fetches or syncs.
 */
export const forkSyncBuiltin = {
  id: 'fork-sync',
  description: 'Run notrecode from a fork: see how far it is from upstream, what upstream changed, when to sync, and sync it.',
  enabledByDefault: true,
  config: ForkSyncOptions,
  manifest: { tags: ['vcs'] as const, area: 'general' as const, name: 'Fork sync', capabilities: { operations: ['fork.*'] } },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async (config: ForkSyncOptions) => {
    const { forkSyncPlugin } = await import('./index.ts')
    return [forkSyncPlugin(config)]
  },
}
