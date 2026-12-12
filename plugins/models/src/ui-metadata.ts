import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Models: the model catalog and what a turn would run on; reads only. Listed while models is on. */
export const modelsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'models',
  id: 'models',
  title: 'Models',
  group: 'harness',
  category: 'models',
  icon: 'model',
  keywords: 'models catalog default limits context recommend',
  description: 'The models each account offers, and the defaults.',
  rank: 13,
  source: { _tag: 'Island', module: '@notrecode/models/ui/models' },
} satisfies UiContribution
