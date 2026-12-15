import { Schema } from 'effect'
import { makePanelChannels } from './panel-channel.ts'

/**
 * What the thread panel tells its header islands (goal chip, branches, context meter and plan mode) on every draw: the
 * thread and run the tab shows. Each island reads and writes its own data through operations; these are the facts it
 * cannot read itself, because the panel decides them. The panel moves into `plugins/threads` (`4f-panel`), so its
 * channels live beside the other page channels a plugin reads.
 */
export const ThreadHeaderFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  threadId: Schema.String,
  runId: Schema.String,
  /** The tab's run is live: queued, running, waiting or paused. */
  runActive: Schema.Boolean,
})
export type ThreadHeaderFacts = typeof ThreadHeaderFacts.Type

const emptyFacts: ThreadHeaderFacts = { scope: '', threadId: '', runId: '', runActive: false }

const sameFacts = (left: ThreadHeaderFacts, right: ThreadHeaderFacts): boolean =>
  left.scope === right.scope && left.threadId === right.threadId && left.runId === right.runId && left.runActive === right.runActive

/** One channel per thread tab, by the layout's panel id. */
export const threadHeaderChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })

/** An id in the panel's scope, as `scopedId` draws it on the Foldkit side. */
export const headerId = (facts: ThreadHeaderFacts, base: string): string => (facts.scope === '' ? base : `${base}--${facts.scope}`)
