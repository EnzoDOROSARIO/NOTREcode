import { SkillsSettings } from './settings.ts'

/**
 * The `skills` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). On by
 * default: nothing is read until a call.
 */
export const skillsBuiltin = {
  id: 'skills',
  description: 'Skills: SKILL.md folders installed under <home>/skills (packs) or in the project (.agents/skills), listed and read on demand.',
  enabledByDefault: true,
  config: SkillsSettings,
  manifest: {
    tags: ['agents'] as const,
    area: 'models' as const,
    name: 'Skills',
    capabilities: { operations: ['skills.*'], permissions: ['fs'] as const },
  },
  load: async (config: SkillsSettings) => {
    const { installedSkillsPlugin } = await import('./plugin.ts')
    return [installedSkillsPlugin(config)]
  },
}
