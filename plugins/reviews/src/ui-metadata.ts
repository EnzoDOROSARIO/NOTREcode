import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The pending-reviews panel (`plans/work/plugin-ui.md` §4, row G `reviews`). Its own kind, next to the per-thread
 * `review` app island: this one lists every review waiting for a decision and opens that thread's `review` panel.
 * A single instance, because it lists the whole installation rather than one thread.
 */
export const pendingReviewsPanel = {
  _tag: 'PanelKind',
  plugin: 'reviews',
  id: 'reviews',
  title: 'Reviews',
  description: 'Runs held for a person to accept or send back.',
  icon: 'branch',
  multiple: false,
  // The reviews waiting for a decision (99+ past a hundred). A review asked for or settled is an inbox notice, so the
  // inbox's stream is when the count changes.
  badge: { operation: 'reviews.list', input: { status: 'pending', limit: 100 }, watch: 'inbox.watch' },
  source: { _tag: 'Island', module: '@notrecode/reviews/ui/pending' },
} satisfies UiContribution

/**
 * DSH's diff stat in the thread's top bar (owner round 5): "+386 −347", opening the Review panel on the thread's change
 * set. In `thread.header.actions`, before the workspace chip it describes.
 */
export const diffStatChip = {
  _tag: 'SlotItem',
  plugin: 'reviews',
  slot: 'thread.header.actions',
  id: 'reviews.diff-stat',
  // Owner round 44's bar: presence, the model, the diff, Land, then Share last before the ⋯.
  before: ['workspace-jj.chip', 'invites.share'],
  title: 'Changes',
  // Owner round 38: the bar's first claim, on a phone too; it draws nothing until the thread changed something.
  placement: 'bar',
  source: { _tag: 'Island', module: '@notrecode/reviews/ui/diff-stat' },
} satisfies UiContribution

/** Review: one change set per thread, read from the panel’s `threadId`, so two threads’ panels stay apart. */
export const reviewPanel = {
  _tag: 'PanelKind',
  plugin: 'reviews',
  id: 'review',
  title: 'Review',
  icon: 'branch',
  multiple: true,
  params: ['threadId'],
  threadLauncher: true,
  description: 'What this thread changed, file by file, with comments.',
  source: { _tag: 'Island', module: '@notrecode/reviews/ui/review' },
} satisfies UiContribution
