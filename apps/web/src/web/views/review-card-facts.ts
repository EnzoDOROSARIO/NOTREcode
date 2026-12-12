import { Review } from '@notrecode/reviews/contracts'
import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'

export const Side = Schema.Literals(['new', 'old'])
export const Draft = Schema.Struct({ file: Schema.String, line: Schema.Int, side: Side, text: Schema.String })
export const Decision = Schema.Literals(['accept', 'changes', 'reject'])

/**
 * What the thread panel tells its review card (`review-card-component.ts`) on every draw. The panel keeps the review,
 * because the page's review commands (`page.review.*`) and the ui-control snapshot read it; the card draws it.
 */
export const ReviewCardFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  review: Schema.NullOr(Review),
  draft: Schema.NullOr(Draft),
  changes: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type ReviewCardFacts = typeof ReviewCardFacts.Type

const emptyFacts: ReviewCardFacts = { scope: '', review: null, draft: null, changes: '', busy: false, error: '' }

const sameFacts = (left: ReviewCardFacts, right: ReviewCardFacts): boolean =>
  left.scope === right.scope &&
  left.review === right.review &&
  left.draft === right.draft &&
  left.changes === right.changes &&
  left.busy === right.busy &&
  left.error === right.error

/** One channel per thread tab, by the layout's panel id. */
export const reviewCardChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
