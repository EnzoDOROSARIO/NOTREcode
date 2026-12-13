import { EvalsOptions } from './options.ts'

export { EvalsOptions }

/**
 * The `evals` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`). Off by
 * default: a real eval spends tokens, money and machine time, so it ships off until someone turns it on (`notre plugins
 * enable evals`). It adds six operations and one table; a run starts notrecode in a scratch home of its own.
 */
export const evalsBuiltin = {
  id: 'evals',
  description:
    'Evals: run small deterministic tasks under several agent configurations, each run isolated and cost-gated, and compare pass, cost, tokens and time.',
  enabledByDefault: false,
  config: EvalsOptions,
  manifest: {
    tags: ['agents', 'experimental'] as const,
    name: 'Evals',
    area: 'advanced' as const,
    requires: { plugins: ['models'] },
    capabilities: { operations: ['evals.*'], access: { operations: ['runtime.info', 'agents.templates', 'agentPresets.show', 'skills.get'] } },
  },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async (config: EvalsOptions) => {
    const { evalsPlugin } = await import('./index.ts')
    return [evalsPlugin(config)]
  },
}
