import { ProjectChecksOptions } from './contracts.ts'

/** The `project-checks` built-in entry, as data. Off until enabled: checks run commands. */
export const projectChecksBuiltin = {
  id: 'project-checks',
  description: 'Project checks: declared typecheck/lint/test commands run on demand or after a turn, with receipts ("done means checks passed").',
  enabledByDefault: false,
  config: ProjectChecksOptions,
  manifest: {
    tags: ['vcs', 'agents'] as const,
    area: 'models' as const,
    name: 'Project checks',
    capabilities: { operations: ['checks.*'], permissions: ['process'] as const },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: ProjectChecksOptions) => {
    const { projectChecksPlugin } = await import('./plugin.ts')
    return [projectChecksPlugin(config)]
  },
}
