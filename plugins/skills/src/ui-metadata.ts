import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › Skills: the skills agents can load, searched, read and removed. Listed while skills is on. */
export const skillsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'skills',
  id: 'skills',
  title: 'Skills',
  group: 'harness',
  category: 'models',
  icon: 'check',
  keywords: 'skills instructions import remove SKILL.md',
  description: 'The skills agents can load, and their instructions.',
  rank: 10,
  source: { _tag: 'Island', module: '@maocode/skills/ui/skills' },
} satisfies UiContribution
