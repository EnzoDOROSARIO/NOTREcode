import { Schema } from 'effect'

/**
 * One JSON frame per WebSocket message, adapted from poc/multiplayer. `input` and `output` carry values encoded
 * with the operation's own Schemas, so the transport stays generic over every registered operation.
 */
const request = { id: Schema.String, operation: Schema.String, input: Schema.Unknown }

export const ClientFrame = Schema.Union([
  Schema.TaggedStruct('Invoke', request),
  Schema.TaggedStruct('Subscribe', request),
  Schema.TaggedStruct('Unsubscribe', { id: Schema.String }),
])
export type ClientFrame = typeof ClientFrame.Type

export const ServerFrame = Schema.Union([
  /** First frame on a connection; the client shows it so a reconnect is visible. */
  Schema.TaggedStruct('Welcome', { connectionId: Schema.String }),
  Schema.TaggedStruct('Generation', { id: Schema.Number, plugins: Schema.Array(Schema.String) }),
  Schema.TaggedStruct('Result', { id: Schema.String, output: Schema.Unknown }),
  Schema.TaggedStruct('Element', { id: Schema.String, output: Schema.Unknown }),
  Schema.TaggedStruct('Complete', { id: Schema.String }),
  Schema.TaggedStruct('Failure', { id: Schema.String, tag: Schema.String, message: Schema.String }),
])
export type ServerFrame = typeof ServerFrame.Type

export const decodeClientFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientFrame))
export const decodeServerFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerFrame))
export const encodeFrame = (frame: ClientFrame | ServerFrame): string => JSON.stringify(frame)
