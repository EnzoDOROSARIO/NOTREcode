import { Message as ThreadMessageSchema } from '@notrecode/threads/contracts'
import { Schema } from 'effect'

/** A thread this panel showed: drawn at once when the panel opens it again, while its watch catches up. */
export const RecentThread = Schema.Struct({
  threadId: Schema.String,
  messages: Schema.Array(ThreadMessageSchema),
  thumbs: Schema.Record(Schema.String, Schema.String),
})
type RecentThread = typeof RecentThread.Type

const kept = 8

/** `left` first (replacing its older copy), the `kept` most recent after it; a thread with nothing drawn is not kept. */
export const remember = (options: { readonly recent: ReadonlyArray<RecentThread>; readonly left: RecentThread }): ReadonlyArray<RecentThread> =>
  options.left.threadId === '' || options.left.messages.length === 0
    ? options.recent
    : [options.left, ...options.recent.filter(entry => entry.threadId !== options.left.threadId)].slice(0, kept)
