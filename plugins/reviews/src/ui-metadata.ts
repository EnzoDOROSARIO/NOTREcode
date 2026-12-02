import type { UiContribution } from '@maocode/runtime-contracts/ui'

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
  icon: 'branch',
  multiple: false,
  source: { _tag: 'Island', module: '@maocode/reviews/ui/pending' },
} satisfies UiContribution
