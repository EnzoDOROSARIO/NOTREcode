import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'
import { TimelineItem } from '../timeline.ts'

/**
 * What the thread view tells its timeline (`timeline-component.ts`) on every draw: the rows it would draw, already
 * windowed, and the per-tab presentation the thread view keeps (which tool rows are open, the thumbnails it read). The
 * thread view keeps the messages, the live step and the run, because the composer, the run control, replay and the
 * page's commands read that Model.
 */
export const TimelineFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  threadId: Schema.String,
  items: Schema.Array(TimelineItem),
  /** Rows above the window, or a page before the oldest loaded one: the read-ahead mark is drawn above the rows. */
  earlier: Schema.Boolean,
  /** Tool rows the reader opened. */
  expanded: Schema.Array(Schema.String),
  /**
   * Image thumbnails by uri: sent attachments (`artifact:`) and the images a message names once read (a workspace path);
   * `''` while loading or when unavailable.
   */
  thumbs: Schema.Record(Schema.String, Schema.String),
  /** Images a message names that could not be read, by uri: why, in the page's words. */
  unreadable: Schema.Record(Schema.String, Schema.String),
})
export type TimelineFacts = typeof TimelineFacts.Type

const emptyFacts: TimelineFacts = { scope: '', threadId: '', items: [], earlier: false, expanded: [], thumbs: {}, unreadable: {} }

const sameFacts = (left: TimelineFacts, right: TimelineFacts): boolean =>
  left.scope === right.scope &&
  left.threadId === right.threadId &&
  left.items === right.items &&
  left.earlier === right.earlier &&
  left.expanded === right.expanded &&
  left.thumbs === right.thumbs &&
  left.unreadable === right.unreadable

/** One channel per thread tab, by the layout's panel id. */
export const timelineChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
