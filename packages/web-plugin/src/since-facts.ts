import { makePanelChannels } from './panel-channel.ts'

/**
 * What happened since the reader left, for the line the timeline draws where they stopped reading ("Since you left · 2
 * turns · 3 files"). The plugin that reads the recap publishes it for its own panel; with none, the line says its words
 * alone. `threadId` keeps a panel that moved to another thread from reading the last one's.
 */
export interface SinceFacts {
  readonly threadId: string
  readonly text: string
}

export const sinceFactsChannels = makePanelChannels<SinceFacts>({
  empty: { threadId: '', text: '' },
  same: (left, right) => left.threadId === right.threadId && left.text === right.text,
})
