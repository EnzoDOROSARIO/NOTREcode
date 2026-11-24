import { defineOperation, type ParticipantKind } from '@maocode/kernel'
import { Schema } from 'effect'

export const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const satisfies ReadonlyArray<ParticipantKind>

export const ParticipantRef = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(participantKinds),
  installation: Schema.NullOr(Schema.String),
})
export type ParticipantRef = typeof ParticipantRef.Type

const Title = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))
const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Millis = Schema.Int

export const Thread = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  createdBy: ParticipantRef,
  createdAt: Millis,
  updatedAt: Millis,
  /** Set while the thread is archived; unarchiving clears it. */
  archivedAt: Schema.NullOr(Millis),
})
export type Thread = typeof Thread.Type

/**
 * What a message carries. A tagged union so the agent loop can store whole turns; `Extension` holds kinds this
 * contract does not know yet (`kind` names it, `data` is any JSON), so a plugin adds a part kind without a fork.
 */
export const MessagePart = Schema.Union([
  Schema.TaggedStruct('Text', { text: Schema.String }),
  Schema.TaggedStruct('ToolCall', { callId: Schema.String, tool: Schema.String, input: Schema.Json }),
  Schema.TaggedStruct('ToolResult', { callId: Schema.String, output: Schema.Json, isError: Schema.Boolean }),
  Schema.TaggedStruct('AttachmentRef', {
    uri: Schema.String,
    mediaType: Schema.String,
    name: Schema.optionalKey(Schema.String),
    size: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct('Extension', { kind: Schema.String, data: Schema.Json }),
])
export type MessagePart = typeof MessagePart.Type

/** Provenance (`author`, `onBehalfOf`, `correlationId`) is stamped from the invocation, never taken from the input. */
export const Message = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  /** Monotonic per thread, starting at 1. The resume cursor of `messages.watch` and the page cursor of `messages.list`. */
  seq: Seq,
  parts: Schema.Array(MessagePart),
  author: ParticipantRef,
  onBehalfOf: Schema.NullOr(ParticipantRef),
  correlationId: Schema.String,
  at: Millis,
})
export type Message = typeof Message.Type

export class ThreadNotFound extends Schema.TaggedError<ThreadNotFound>()('ThreadNotFound', {
  thread: Schema.String,
  hint: Schema.String,
}) {}

export class ThreadArchived extends Schema.TaggedError<ThreadArchived>()('ThreadArchived', {
  thread: Schema.String,
  hint: Schema.String,
}) {}

export class ThreadsStorageFailure extends Schema.TaggedError<ThreadsStorageFailure>()('ThreadsStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const ReadError = Schema.Union([ThreadNotFound, ThreadsStorageFailure])
const WriteError = Schema.Union([ThreadNotFound, ThreadArchived, ThreadsStorageFailure])

const ThreadId = Schema.Struct({ thread: Schema.String })

export const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Create a thread, recorded as created by the calling participant. Runs only when the user asked.',
  input: Schema.Struct({ title: Title, project: Schema.optionalKey(Schema.String) }),
  output: Thread,
  error: ThreadsStorageFailure,
})

export const threadsGet = defineOperation({
  id: 'threads.get',
  kind: 'query',
  description: 'Read one thread by id, archived or not.',
  input: ThreadId,
  output: Thread,
  error: ReadError,
})

export const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  description: 'List threads, most recently updated first. Archived threads are left out unless `includeArchived` is true.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String), includeArchived: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Array(Thread),
  error: ThreadsStorageFailure,
})

export const ThreadsEvent = Schema.Union([
  Schema.TaggedStruct('Snapshot', { threads: Schema.Array(Thread) }),
  Schema.TaggedStruct('Upserted', { thread: Thread }),
  /** The thread left the watched set (archived while `includeArchived` is false). */
  Schema.TaggedStruct('Removed', { thread: Schema.String }),
])
export type ThreadsEvent = typeof ThreadsEvent.Type

export const threadsWatch = defineOperation({
  id: 'threads.watch',
  kind: 'subscription',
  description: 'Live thread list: one snapshot (as `threads.list`), then an `Upserted` or `Removed` per change. Apply in order.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String), includeArchived: Schema.optionalKey(Schema.Boolean) }),
  output: ThreadsEvent,
  error: ThreadsStorageFailure,
  // A restart re-sends a full snapshot, which replaces the client's list, so picking up new contributions is safe.
  onGenerationChange: 'restart',
})

export const threadsRename = defineOperation({
  id: 'threads.rename',
  kind: 'mutation',
  description: 'Rename a thread. Runs only when the user asked; renaming again restores the old title.',
  input: Schema.Struct({ thread: Schema.String, title: Title }),
  output: Thread,
  error: WriteError,
})

export const threadsArchive = defineOperation({
  id: 'threads.archive',
  kind: 'mutation',
  description: 'Archive a thread: hidden from lists, read-only, nothing deleted. Runs only when the user asked; `threads.unarchive` reverses it.',
  input: ThreadId,
  output: Thread,
  error: ReadError,
})

export const threadsUnarchive = defineOperation({
  id: 'threads.unarchive',
  kind: 'mutation',
  description: 'Restore an archived thread. Runs only when the user asked.',
  input: ThreadId,
  output: Thread,
  error: ReadError,
})

export const messagesSend = defineOperation({
  id: 'messages.send',
  kind: 'mutation',
  description: 'Post a message to a thread as the calling participant. Runs only when the participant asked to post.',
  input: Schema.Struct({ thread: Schema.String, parts: Schema.NonEmptyArray(MessagePart) }),
  output: Message,
  error: WriteError,
})

export const messagesList = defineOperation({
  id: 'messages.list',
  kind: 'query',
  description:
    'One page of a thread. `order: "desc"` (default "asc") reads newest first; `cursor` is the last `seq` of the previous page. `next` is the cursor of the following page, null on the last one.',
  input: Schema.Struct({
    thread: Schema.String,
    cursor: Schema.optionalKey(Seq),
    order: Schema.optionalKey(Schema.Literals(['asc', 'desc'])),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  output: Schema.Struct({ messages: Schema.Array(Message), next: Schema.NullOr(Seq) }),
  error: ReadError,
})

export const MessagesEvent = Schema.Union([
  /** Every message after the input cursor. `cursor` is the seq to resume from. */
  Schema.TaggedStruct('Snapshot', { thread: Schema.String, messages: Schema.Array(Message), cursor: Seq }),
  Schema.TaggedStruct('Delta', { message: Message, cursor: Seq }),
])
export type MessagesEvent = typeof MessagesEvent.Type

export const messagesWatch = defineOperation({
  id: 'messages.watch',
  kind: 'subscription',
  description:
    'Live view of a thread: a snapshot of messages after `cursor`, then one delta per new message. Reconnect with the last `cursor` received to resume without gaps or duplicates.',
  input: Schema.Struct({ thread: Schema.String, cursor: Schema.optionalKey(Seq) }),
  output: MessagesEvent,
  error: ReadError,
  // A reload restarts the stream from the last element's seq, so new contributions apply without replaying messages.
  onGenerationChange: 'restart',
  resume: { cursor: event => String(event.cursor), from: (input, cursor) => ({ ...input, cursor: Number(cursor) }) },
})

export const Presence = Schema.Struct({
  thread: Schema.String,
  state: Schema.Literals(['attended', 'unattended']),
  /** One entry per open `messages.watch` subscription. */
  watchers: Schema.Array(ParticipantRef),
})
export type Presence = typeof Presence.Type

export const presenceGet = defineOperation({
  id: 'presence.get',
  kind: 'query',
  description: 'Who watches a thread right now. `attended` means at least one human does; agents alone leave it `unattended`.',
  input: ThreadId,
  output: Presence,
  error: ReadError,
})

export const operations = [
  threadsCreate,
  threadsGet,
  threadsList,
  threadsWatch,
  threadsRename,
  threadsArchive,
  threadsUnarchive,
  messagesSend,
  messagesList,
  messagesWatch,
  presenceGet,
] as const
