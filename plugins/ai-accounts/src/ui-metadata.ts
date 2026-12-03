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

/**
 * The thread header's account and model (owner round 8): right after the workspace chip, before the thread's ⋯; last of
 * the plugins' items, so a phone's three-item header folds it first (the composer names the model there).
 */
export const routeChip = {
  _tag: 'SlotItem',
  plugin: 'ai-accounts',
  slot: 'thread.header.actions',
  id: 'ai-accounts.route',
  title: 'Account and model',
  after: ['workspace-jj.chip'],
  source: { _tag: 'Island', module: '@maocode/ai-accounts/ui/route-chip' },
} satisfies UiContribution
