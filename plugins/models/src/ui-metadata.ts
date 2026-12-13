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

/**
 * Whether a turn can answer (`models.readiness`), as two status items: the model a turn reaches, under `Model &
 * approvals`, and the verdict naming the one command that changes it, which `notre status` prints first. Offered hidden
 * on a bar; Settings › Models says the same.
 */
export const modelsStatusItems = [
  {
    _tag: 'StatusItem',
    plugin: 'models',
    id: 'model',
    title: 'Model',
    query: { operation: 'models.readiness' },
    label: ['model {model}'],
    section: 'Model & approvals',
    hiddenByDefault: true,
  },
  {
    _tag: 'StatusItem',
    plugin: 'models',
    id: 'verdict',
    title: 'Can a turn answer',
    query: { operation: 'models.readiness' },
    label: ['{verdict}'],
    tone: 'warning',
    section: 'Verdict',
    hiddenByDefault: true,
  },
] satisfies ReadonlyArray<UiContribution>
