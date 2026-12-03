import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * A thread's message queue (DSH's queued input): what a person typed while a turn ran and wants sent after it, not
 * read by the running turn the way a steer is. Each message waits unposted; when the thread's turn completes, the first
 * one is sent as the next turn, the rest wait for theirs. A failed or stopped turn sends nothing: the person decides,
 * with Send now or Remove.
 */

export const QueuedMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  text: Schema.String,
  createdAt: Schema.Number,
})
export type QueuedMessage = typeof QueuedMessage.Type

/** The queue could not be read or changed. Recovery is in `hint`. */
export class QueueFailure extends Schema.TaggedError<QueueFailure>()('QueueFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const agentQueueList = defineOperation({
  id: 'agent.queue.list',
  kind: 'query',
  description: "The thread's queued messages, oldest first: what is sent, one per turn, after the turn that runs now completes. Read-only.",
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ messages: Schema.Array(QueuedMessage) }),
  error: QueueFailure,
})

export const agentQueueAdd = defineOperation({
  id: 'agent.queue.add',
  kind: 'mutation',
  description:
    'Queues a message on a thread, to be sent as its next turn once the turn that runs now completes. A thread with no turn running sends it at once (`sent` names the turn). Runs only when the user asked.',
  input: Schema.Struct({ threadId: Schema.String, text: Schema.NonEmptyString }),
  output: Schema.Struct({ queued: Schema.NullOr(QueuedMessage), sent: Schema.NullOr(Schema.Struct({ runId: Schema.String })) }),
  error: QueueFailure,
})

export const agentQueueRemove = defineOperation({
  id: 'agent.queue.remove',
  kind: 'mutation',
  description:
    'Removes one queued message before it is sent and answers it (`removed`), so an edit can put its text back in the composer; `removed: null` when it was already sent or removed. Runs only when the user asked.',
  input: Schema.Struct({ threadId: Schema.String, id: Schema.String }),
  output: Schema.Struct({ removed: Schema.NullOr(QueuedMessage) }),
  error: QueueFailure,
})

export const agentQueueMove = defineOperation({
  id: 'agent.queue.move',
  kind: 'mutation',
  description:
    "Moves one queued message to `index` in its thread's queue (0 runs first; past the end means last) and answers the new order. `moved: false` when it was already sent or removed. Nothing is sent. Runs only when the user asked.",
  input: Schema.Struct({ threadId: Schema.String, id: Schema.String, index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  output: Schema.Struct({ moved: Schema.Boolean, messages: Schema.Array(QueuedMessage) }),
  error: QueueFailure,
})

export const agentQueueSend = defineOperation({
  id: 'agent.queue.send',
  kind: 'mutation',
  description:
    'Sends one queued message now instead of waiting: as a steer the running turn reads at its next step, or as a new turn when none runs. `sent: null` when it was already sent or removed. Runs only when the user asked.',
  input: Schema.Struct({ threadId: Schema.String, id: Schema.String }),
  output: Schema.Struct({ sent: Schema.NullOr(Schema.Struct({ runId: Schema.String })) }),
  error: QueueFailure,
})

export const queueOperations = [agentQueueList, agentQueueAdd, agentQueueRemove, agentQueueMove, agentQueueSend] as const
