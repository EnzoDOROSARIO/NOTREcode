import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Improve: the installation's own friction and proposals, reviewed by a person. Listed while self-improve is on. */
export const improveSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'self-improve',
  id: 'improve',
  title: 'Improve',
  group: 'harness',
  category: 'advanced',
  icon: 'plan',
  keywords: 'improve friction proposals retro review',
  description: 'Friction notrecode recorded, and what to change.',
  rank: 12,
  source: { _tag: 'Island', module: '@notrecode/self-improve/ui/improve' },
} satisfies UiContribution
