import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Memory: the notes agents remember across threads, searched, added and forgotten. Listed while memory is on. */
export const memorySettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'memory',
  id: 'memory',
  title: 'Memory',
  group: 'harness',
  category: 'models',
  icon: 'chat',
  keywords: 'memory notes remember forget search',
  description: 'What agents remember across threads.',
  rank: 11,
  source: { _tag: 'Island', module: '@notrecode/memory/ui/memory' },
} satisfies UiContribution
