import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The catch-up bar of a thread's timeline (`thread.body`, after the timeline): it lands the reader on the "Since you
 * left" line when the thread opens, and pins a quiet row to the pane's foot while they read above the newest message.
 */
export const catchUpBar = {
  _tag: 'SlotItem',
  plugin: 'catch-up',
  slot: 'thread.body',
  id: 'catch-up.bar',
  after: ['core:timeline'],
  title: 'Catch-up',
  source: { _tag: 'Island', module: '@notrecode/catch-up/ui/bar' },
} satisfies UiContribution
