import { Schema } from 'effect'
import { makePanelChannels } from '@notrecode/web-plugin/panel-channel'
import { TimelineItem } from '@notrecode/threads/timeline'

/**
 * What the thread view tells its timeline (`timeline-component.ts`) on every draw: the rows it would draw, already
 * windowed, and the per-tab presentation the thread view keeps (which tool rows are open, the thumbnails it read). The
 * thread view keeps the messages, the live step and the run, because the composer, the run control, replay and the
 * page's commands read that Model.
 */
/** The end of the loaded messages a page is read at. */
export const PageEdge = Schema.Literals(['earlier', 'later'])

/**
 * Where a reader stopped in the space of messages not loaded, further than a page from the rows: the message its
 * estimated height puts there, and how far above the timeline's end the middle of the pane is, in pixels.
 */
export const FarPlace = Schema.Struct({ seq: Schema.Number, offset: Schema.Number })
export type FarPlace = typeof FarPlace.Type

export const TimelineFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  threadId: Schema.String,
  items: Schema.Array(TimelineItem),
  /** Rows above the window, or a page before the oldest loaded one: the read-ahead mark is drawn above the rows. */
  earlier: Schema.Boolean,
  /**
   * Messages above the drawn window: not loaded yet (`earlier` is the oldest loaded seq, and a thread's seqs are
   * contiguous) plus the loaded ones the window still hides. The timeline reserves their estimated height above the
   * rows, so the scroll range hardly moves as pages land (`timeline-component.ts` `HistoryReserve`).
   */
  above: Schema.Number,
  /** Messages the drawn rows stand for: the per-message height the reservation is estimated from. */
  drawn: Schema.Number,
  /**
   * The seq the rows stop at while newer messages are not loaded; null when they reach the newest one. Those the reader
   * scrolled away from keep their height below the rows (`timeline-component.ts` `LaterReserve`).
   */
  later: Schema.NullOr(Schema.Number),
  /** Messages known after `later`: how many the space below the rows stands for. */
  below: Schema.Number,
  /**
   * The rows were read around a place the reader dragged to: `offset` pixels above the timeline's end belongs the height
   * `share` of the way down the rows. Null when the rows came another way.
   */
  placed: Schema.NullOr(Schema.Struct({ seq: Schema.Number, offset: Schema.Number, share: Schema.Number })),
  /** A jump is still on its way to its row: the end of the rows is not watched until it is there. */
  landing: Schema.Boolean,
  /** Which open of the thread this is: a page asked for by the one before is asked for again. */
  opened: Schema.Number,
  /** Why the page the grey rows stand for is not there: it failed (`reason`), or takes long (`reason` empty). Null: neither. */
  late: Schema.NullOr(Schema.Struct({ edge: PageEdge, reason: Schema.String })),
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

const emptyFacts: TimelineFacts = {
  scope: '',
  threadId: '',
  items: [],
  earlier: false,
  above: 0,
  drawn: 0,
  later: null,
  below: 0,
  placed: null,
  landing: false,
  opened: 0,
  late: null,
  expanded: [],
  thumbs: {},
  unreadable: {},
}

const sameFacts = (left: TimelineFacts, right: TimelineFacts): boolean =>
  left.scope === right.scope &&
  left.threadId === right.threadId &&
  left.items === right.items &&
  left.earlier === right.earlier &&
  left.above === right.above &&
  left.drawn === right.drawn &&
  left.later === right.later &&
  left.below === right.below &&
  left.placed === right.placed &&
  left.opened === right.opened &&
  left.late?.edge === right.late?.edge &&
  left.late?.reason === right.late?.reason &&
  left.expanded === right.expanded &&
  left.thumbs === right.thumbs &&
  left.unreadable === right.unreadable

/** One channel per thread tab, by the layout's panel id. */
export const timelineChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
