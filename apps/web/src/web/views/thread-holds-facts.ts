import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'

export const ThreadHoldsFacts = Schema.Struct({ scope: Schema.String, threadId: Schema.String, open: Schema.Boolean })
export type ThreadHoldsFacts = typeof ThreadHoldsFacts.Type

const emptyFacts: ThreadHoldsFacts = { scope: '', threadId: '', open: false }
export const threadHoldsChannels = makePanelChannels({
  empty: emptyFacts,
  same: (left, right) => left.scope === right.scope && left.threadId === right.threadId && left.open === right.open,
})
