import type { ThreadBandView } from '@notrecode/runtime-contracts/thread-bands'
import { makePanelChannels } from '@notrecode/web-plugin/panel-channel'

const unread: ReadonlyArray<ThreadBandView> = []

/**
 * What the bands of each thread this page showed said last, one channel per thread: the thread's line reads them, and the
 * composer's edge names the first that failed or needs the person. A thread opened again draws its line on the first
 * frame, and a reconnect keeps it while the next read runs.
 */
export const lineViews = {
  ...makePanelChannels<ReadonlyArray<ThreadBandView>>({ empty: unread, same: (left, right) => left === right }),
  /** Whether a read of this thread answered yet. */
  read: (threadId: string): boolean => lineViews.of(threadId).current() !== unread,
}
