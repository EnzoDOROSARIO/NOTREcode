import { Schema } from 'effect'

/**
 * Wire protocol: one JSON frame per WebSocket message. `input` and `output` carry values encoded with the
 * operation's own Schemas, so the transport stays generic over every registered operation.
 */
const request = { id: Schema.String, operation: Schema.String, input: Schema.Unknown, correlationId: Schema.optionalKey(Schema.String) }

export const ClientFrame = Schema.Union([
  Schema.TaggedStruct('Invoke', request),
  Schema.TaggedStruct('Subscribe', request),
  Schema.TaggedStruct('Unsubscribe', { id: Schema.String }),
])
export type ClientFrame = typeof ClientFrame.Type

export const FailureInfo = Schema.Struct({ tag: Schema.String, message: Schema.String })
export type FailureInfo = typeof FailureInfo.Type

export const ServerFrame = Schema.Union([
  Schema.TaggedStruct('Result', { id: Schema.String, output: Schema.Unknown }),
  Schema.TaggedStruct('Element', { id: Schema.String, output: Schema.Unknown }),
  Schema.TaggedStruct('Complete', { id: Schema.String }),
  Schema.TaggedStruct('Failure', { id: Schema.String, error: FailureInfo }),
])
export type ServerFrame = typeof ServerFrame.Type

export const decodeClientFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientFrame))
export const decodeServerFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerFrame))
export const encodeFrame = (frame: ClientFrame | ServerFrame): string => JSON.stringify(frame)
