import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** DSH's account chips in the status bar: each enabled account's quota at a glance, its cards on a press. */
export const accountStatusChips = {
  _tag: 'SlotItem',
  plugin: 'ai-accounts',
  slot: 'statusbar.items',
  id: 'ai-accounts.status',
  title: 'AI accounts',
  source: { _tag: 'Island', module: '@maocode/ai-accounts/ui/status' },
} satisfies UiContribution
