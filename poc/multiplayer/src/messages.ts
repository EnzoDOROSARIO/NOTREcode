import { defineOperation, type ParticipantKind } from '@maocode/kernel'
import { Schema } from 'effect'

export const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const satisfies ReadonlyArray<ParticipantKind>

export const ParticipantRef = Schema.Struct({ id: Schema.String, kind: Schema.Literals(participantKinds) })
export type ParticipantRef = typeof ParticipantRef.Type

/** Provenance is stamped by the server from the authenticated invocation, never taken from the client payload. */
export const Message = Schema.Struct({
  thread: Schema.String,
  seq: Schema.Number,
  text: Schema.String,
  author: ParticipantRef,
  onBehalfOf: Schema.optionalKey(ParticipantRef),
  correlationId: Schema.String,
  at: Schema.Number,
})
export type Message = typeof Message.Type

export const WatchEvent = Schema.Union([
  Schema.TaggedStruct('Snapshot', { thread: Schema.String, messages: Schema.Array(Message), cursor: Schema.Number }),
  Schema.TaggedStruct('Delta', { message: Message }),
])
export type WatchEvent = typeof WatchEvent.Type

export const messagesSend = defineOperation({
  id: 'messages.send',
  kind: 'mutation',
  description: 'Post a message to a thread as the calling participant. Runs only when the participant asked to post.',
  input: Schema.Struct({ thread: Schema.String, text: Schema.String }),
  output: Message,
})

export const messagesWatch = defineOperation({
  id: 'messages.watch',
  kind: 'subscription',
  description: 'Live view of a thread: one snapshot of messages after `after`, then one delta per new message.',
  input: Schema.Struct({ thread: Schema.String, after: Schema.optionalKey(Schema.Number) }),
  output: WatchEvent,
  onGenerationChange: 'restart',
})

export const Presence = Schema.Struct({
  state: Schema.Literals(['attended', 'unattended']),
  participants: Schema.Array(ParticipantRef),
})
export type Presence = typeof Presence.Type

export const presenceGet = defineOperation({
  id: 'presence.get',
  kind: 'query',
  description: 'Who is connected to this installation right now.',
  input: Schema.Struct({}),
  output: Presence,
})
