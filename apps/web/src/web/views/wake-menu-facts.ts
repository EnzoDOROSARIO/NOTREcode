import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'

export const Wake = Schema.Struct({ id: Schema.String, summary: Schema.String })

/** The three sources this menu offers; the contract's wider `WakeSource` accepts them. */
const WakeOn = Schema.Literals(['timer', 'run', 'pr'])
export const Choice = Schema.Struct({ on: WakeOn, target: Schema.String, event: Schema.optionalKey(Schema.String) })
export type Choice = typeof Choice.Type

/**
 * What the thread panel tells its wake menu (`wake-menu-component.ts`) on every draw. The panel keeps whether the
 * menu is open and what it lists, because the palette's "Wake me when…" opens it and the ui-control snapshot reports
 * it; the menu draws it and reports what the person chose.
 */
export const WakeMenuFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  /** The open thread; the menu only shows once a thread exists. */
  threadId: Schema.String,
  /** The run the header shows, so "when this run finishes" can name it, while it is live. */
  runId: Schema.String,
  runActive: Schema.Boolean,
  open: Schema.Boolean,
  wakes: Schema.Array(Wake),
  pr: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type WakeMenuFacts = typeof WakeMenuFacts.Type

const emptyFacts: WakeMenuFacts = { scope: '', threadId: '', runId: '', runActive: false, open: false, wakes: [], pr: '', busy: false, error: '' }

const sameFacts = (left: WakeMenuFacts, right: WakeMenuFacts): boolean =>
  left.scope === right.scope &&
  left.threadId === right.threadId &&
  left.runId === right.runId &&
  left.runActive === right.runActive &&
  left.open === right.open &&
  left.wakes === right.wakes &&
  left.pr === right.pr &&
  left.busy === right.busy &&
  left.error === right.error

/** One channel per thread tab, by the layout's panel id. */
export const wakeMenuChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
