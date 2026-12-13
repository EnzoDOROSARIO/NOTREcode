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

/**
 * The agent and model picker (DSH's model seat beside Send): hung above the focused composer card
 * (`thread.composer.popover`), drawn only while `page.composer.popover` names it; the model chip opens it. Its writes are
 * `models.route.set` (the thread's route, or what new threads start on) and `models.fallbacks.set`.
 */
export const modelPicker = {
  _tag: 'SlotItem',
  plugin: 'models',
  slot: 'thread.composer.popover',
  id: 'models.picker',
  title: 'Model',
  when: [{ param: 'popover', equals: 'models.picker' }],
  source: { _tag: 'Island', module: '@notrecode/models/ui/picker' },
} satisfies UiContribution
