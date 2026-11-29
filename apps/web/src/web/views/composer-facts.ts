import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'
import { Pending } from './attachments.ts'

/**
 * What the thread view tells its composer (`composer-component.ts`) on every draw: the thread view keeps the draft, the
 * files and the run, because the page's commands (`page.composer.type`, `page.composer.send`) and its readback act on
 * that Model, while the composer owns the typing, the keys and the controls.
 */
export const ComposerFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  threadId: Schema.String,
  draft: Schema.String,
  busy: Schema.Boolean,
  runId: Schema.String,
  pending: Schema.Array(Pending),
  error: Schema.String,
  /** An empty new thread with no first-run card: its starter tasks show above the composer. */
  starters: Schema.Boolean,
})
export type ComposerFacts = typeof ComposerFacts.Type

const emptyFacts: ComposerFacts = { scope: '', threadId: '', draft: '', busy: false, runId: '', pending: [], error: '', starters: false }

const sameFacts = (left: ComposerFacts, right: ComposerFacts): boolean =>
  left.scope === right.scope &&
  left.threadId === right.threadId &&
  left.draft === right.draft &&
  left.busy === right.busy &&
  left.runId === right.runId &&
  left.pending === right.pending &&
  left.error === right.error &&
  left.starters === right.starters

/** One channel per thread tab, by the layout's panel id. */
export const composerChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
