import { Schema } from 'effect'

/** The `instructions` built-in entry, as data: it reads the project's files, so a boot without a project leaves it off. */
export const instructionsBuiltin = {
  id: 'instructions',
  description: 'AGENTS.md, CLAUDE.md and rule discovery for the project.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { area: 'general' as const, tags: ['agents'] as const },
  load: async () => {
    const { instructionsPlugin } = await import('./index.ts')
    return [instructionsPlugin()]
  },
}
