import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Settings › General › Fork (owner round 26, r26-img5; GitHub's Sync fork box): what the checkout is, how far it is from
 * upstream, upstream's changelog since they met, why a sync is due, and Fetch, Preview and Sync.
 */
export const forkSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'fork-sync',
  id: 'fork-sync',
  title: 'Fork',
  group: 'harness',
  category: 'general',
  icon: 'refresh',
  keywords: 'fork upstream sync update changelog release remote origin',
  description: 'How this NOTREcode checkout compares with upstream, and syncing it.',
  rank: 5,
  source: { _tag: 'Island', module: '@notrecode/fork-sync/ui/fork-card' },
} satisfies UiContribution

/** The status bar's `Upstream · N`, the update chip's fork variant: drawn only while a sync is due, it opens the card. */
export const forkChip = {
  _tag: 'SlotItem',
  plugin: 'fork-sync',
  slot: 'statusbar.items',
  id: 'fork-sync.chip',
  title: 'Sync fork',
  icon: 'refresh',
  source: { _tag: 'Island', module: '@notrecode/fork-sync/ui/fork-chip' },
} satisfies UiContribution
