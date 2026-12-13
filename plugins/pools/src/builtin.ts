import { PoolsSettings } from './settings.ts'

/**
 * The `pools` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). Off by
 * default: nothing is shared until someone asks for it (axiom 4). Enable it with `notre plugins enable pools`; sharing
 * with peers also needs federation (`notre plugins enable federation`).
 */
export const poolsBuiltin = {
  id: 'pools',
  description:
    'Compute and model capacity pools: members offer capacity, leases bound its use, signed receipts feed a given/taken ledger with a reciprocity guard.',
  enabledByDefault: false,
  config: PoolsSettings,
  manifest: { tags: ['remote', 'experimental'] as const, area: 'advanced' as const, name: 'Pools', capabilities: { operations: ['pools.*'] } },
  load: async (config: PoolsSettings) => {
    const { poolsPlugin } = await import('./plugin.ts')
    return [poolsPlugin(config)]
  },
}
