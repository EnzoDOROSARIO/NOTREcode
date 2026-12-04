import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › Instructions: the instruction files every agent reads, and why each applies. Listed while instructions is on. */
export const instructionsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'instructions',
  id: 'instructions',
  title: 'Instructions',
  group: 'harness',
  category: 'models',
  icon: 'plan',
  keywords: 'instructions agents md rules files',
  description: 'The instruction files every agent reads.',
  rank: 12,
  source: { _tag: 'Island', module: '@maocode/instructions/ui/instructions' },
} satisfies UiContribution
