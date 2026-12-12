import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Skills: the skills agents can load, searched, read and removed. Listed while skills is on. */
export const skillsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'skills',
  id: 'skills',
  title: 'Skills',
  group: 'harness',
  category: 'models',
  icon: 'book',
  keywords: 'skills instructions import remove SKILL.md',
  description: 'The skills agents can load, and their instructions.',
  rank: 10,
  source: { _tag: 'Island', module: '@notrecode/skills/ui/skills' },
} satisfies UiContribution

/** The composer's `@skill:` (and the slash menu's skills): a skill the turn loads by name. */
export const skillsMentionSource = {
  _tag: 'MentionSource',
  plugin: 'skills',
  id: 'skills.skills',
  kind: 'skill',
  title: 'Skills',
  icon: 'book',
  rank: 10,
  bare: 3,
  operation: 'skills.list',
  input: {},
  target: 'name',
  detail: ['{description}'],
  search: ['{name}'],
  chip: { read: { operation: 'skills.list', input: {}, match: 'name' }, prefix: '/', card: ['{description}'] },
} satisfies UiContribution
