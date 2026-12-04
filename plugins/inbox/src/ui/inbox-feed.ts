import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Stream } from 'effect'
import { type InboxEvent, inboxWatch } from '../contracts.ts'

/**
 * The reader's unread inbox, live: the one `inbox.watch` the bell, the Notifications panel and every thread row's badge
 * follow. The transport client shares identical subscriptions and replays what a late one missed, so a page holds one
 * server stream however many rows it draws; a different input per island would open one each.
 */
export const unreadInbox = Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(inboxWatch, {}))))

/** One thread's part of the unread inbox: its rows of a snapshot, and its rows' changes. */
export const threadInbox = (threadId: string) =>
  unreadInbox.pipe(
    Stream.map((event): InboxEvent =>
      event._tag === 'Snapshot' ? { _tag: 'Snapshot', items: event.items.filter(item => item.thread === threadId), cursor: event.cursor } : event,
    ),
    // A removal names no thread: a badge that does not hold the id ignores it.
    Stream.filter(event => event._tag !== 'Upserted' || event.item.thread === threadId),
  )
