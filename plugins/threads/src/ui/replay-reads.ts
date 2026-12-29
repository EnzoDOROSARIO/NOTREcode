import { messagesList, threadsReplay } from '@notrecode/threads/contracts'
import { replayPageSize, ThreadReplayEvent } from '@notrecode/threads/web/thread-replay'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { Effect } from 'effect'

/**
 * What a thread's playback reads: loaded when it opens, so a page that only reads the thread carries neither these
 * calls nor the schema of `threads.replay`.
 */

/** The page of messages that ends at `seq`, oldest first, kept until that thread's events drop it. */
const endingAt = (client: KernelClient['Service'], threadId: string, seq: number) =>
  client
    .invoke(messagesList, { thread: threadId, order: 'desc', cursor: seq + 1, limit: replayPageSize }, { keep: true })
    .pipe(Effect.map(page => page.messages.toReversed()))

export class ReplayReads {
  /** The thread's markers, as this reader sees them, and the page that ends at the marker playback opens on. */
  static readonly opened = Effect.fn('replay open')(function* (client: KernelClient['Service'], threadId: string, at: string) {
    const replay = yield* client.invoke(threadsReplay, { thread: threadId })
    const seq = (replay.markers.find(marker => marker.id === at) ?? replay.markers.at(-1))?.seq ?? replay.through

    return ThreadReplayEvent.Loaded({ replay, messages: yield* endingAt(client, threadId, seq) })
  })
  /** The page that ends at a playhead outside the one loaded. */
  static readonly page = (client: KernelClient['Service'], threadId: string, seq: number) =>
    Effect.map(endingAt(client, threadId, seq), messages => ThreadReplayEvent.Paged({ messages }))
}
