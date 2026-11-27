import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/** A subscription that would wake the two threads forever, or a thread watching itself: the pair is not recorded. */
export class ThreadWatchRefused extends Schema.TaggedError<ThreadWatchRefused>()('ThreadWatchRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The subscriptions table could not be read or written; nothing about the notice is claimed. */
export class ThreadNotifyStorageFailed extends Schema.TaggedError<ThreadNotifyStorageFailed>()('ThreadNotifyStorageFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const threadsUnsubscribe = defineOperation({
  id: 'threads.unsubscribe',
  kind: 'mutation',
  description:
    'Stop the turn-end notices a thread receives from another thread: `threadId` is the thread it was hearing. Defaults the subscriber to the calling thread, so an agent cannot remove another thread’s subscription; a person passes `subscriberThreadId` for a thread with no call scope. Idempotent. Runs only when the user asked.',
  input: Schema.Struct({
    threadId: Schema.NonEmptyString.annotate({ description: 'The thread whose turn ends were being reported.' }),
    subscriberThreadId: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description: 'The thread that heard the notices; defaults to the calling thread’s scope.',
    }),
  }),
  output: Schema.Struct({ removed: Schema.Boolean }),
  error: Schema.Union([ThreadWatchRefused, ThreadNotifyStorageFailed]),
})

export const operations = [threadsUnsubscribe] as const
