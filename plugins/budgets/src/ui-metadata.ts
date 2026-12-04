import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › Budgets: spend limits per window and the runs they hold. Listed while budgets is on. */
export const budgetsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'budgets',
  id: 'budgets',
  title: 'Budgets',
  group: 'harness',
  category: 'advanced',
  icon: 'pause',
  keywords: 'limit spend cost tokens pause held runs',
  description: 'Spend limits per window, and the runs they hold.',
  source: { _tag: 'Island', module: '@maocode/budgets/ui/budgets' },
} satisfies UiContribution
