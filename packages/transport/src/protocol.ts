import { type GenerationInfo as GenerationInfoType, type Participant as ParticipantType, WireError } from '@maocode/kernel'
import { Option, Schema } from 'effect'

/**
 * Wire protocol: one JSON frame per WebSocket message. `input` and `output` carry values encoded with the operation's
 * own Schemas, so the transport stays generic over every registered operation; failures are the kernel's `WireError`.
 *
 * A connection starts with the client's `Hello`; the server answers `Welcome` or `Rejected` and dispatches nothing
 * before a successful `Hello`. Request ids are chosen by the client and scoped to one connection.
 */

const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const

export const Participant: Schema.Codec<ParticipantType> = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(participantKinds),
  installation: Schema.optionalKey(Schema.String),
  onBehalfOf: Schema.optionalKey(Schema.suspend((): Schema.Codec<ParticipantType> => Participant)),
})

const PluginList = Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.String }))
const Ids = Schema.Array(Schema.String)

export const GenerationInfo: Schema.Codec<GenerationInfoType> = Schema.Struct({
  id: Schema.Number,
  identity: Schema.String,
  plugins: PluginList,
  changes: Schema.Struct({ added: Ids, removed: Ids, changed: Ids }),
  diagnostics: Ids,
})

const request = { id: Schema.String, operation: Schema.String, input: Schema.Unknown, correlationId: Schema.optional(Schema.String) }

export const ClientFrame = Schema.Union([
  Schema.TaggedStruct('Hello', { token: Schema.String }),
  Schema.TaggedStruct('Invoke', request),
  /** `cursor` resumes a subscription: the server sets it as the `cursor` field of the input. */
  Schema.TaggedStruct('Stream', { ...request, cursor: Schema.optional(Schema.String) }),
  /** Cancels an `Invoke` or a `Stream` by id. */
  Schema.TaggedStruct('Cancel', { id: Schema.String }),
])
export type ClientFrame = typeof ClientFrame.Type

export const ServerFrame = Schema.Union([
  Schema.TaggedStruct('Welcome', { participant: Participant, generation: GenerationInfo }),
  /** Sent instead of `Welcome`; the server closes the connection right after. */
  Schema.TaggedStruct('Rejected', { reason: Schema.String }),
  Schema.TaggedStruct('Generation', { generation: GenerationInfo }),
  Schema.TaggedStruct('Result', { id: Schema.String, output: Schema.Unknown }),
  /** `cursor` is copied from the element's own `cursor` field when it has one. */
  Schema.TaggedStruct('Element', { id: Schema.String, output: Schema.Unknown, cursor: Schema.optional(Schema.String) }),
  Schema.TaggedStruct('Complete', { id: Schema.String }),
  Schema.TaggedStruct('Failure', { id: Schema.String, error: WireError }),
  /** A frame the server could not decode. The connection stays open. */
  Schema.TaggedStruct('ProtocolError', { message: Schema.String }),
])
export type ServerFrame = typeof ServerFrame.Type

export const decodeClientFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientFrame))
export const decodeServerFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerFrame))
export const encodeClientFrame = Schema.encodeSync(Schema.fromJsonString(ClientFrame))
export const encodeServerFrame = Schema.encodeSync(Schema.fromJsonString(ServerFrame))

const decodeCursor = Schema.decodeUnknownOption(Schema.Struct({ cursor: Schema.String }))

/** The resume cursor an encoded stream element carries, if it has one. */
export const cursorOf = (output: unknown): string | undefined =>
  Option.match(decodeCursor(output), { onNone: () => undefined, onSome: element => element.cursor })

const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

/** The encoded input with its `cursor` field set, or `None` when the input is not an object and so cannot take one. */
export const withCursor = (input: unknown, cursor: string): Option.Option<Readonly<Record<string, unknown>>> =>
  Option.map(decodeRecord(input), fields => ({ ...fields, cursor }))
