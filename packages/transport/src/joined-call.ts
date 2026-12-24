import { Schema } from 'effect'
import { request, streamRequest } from './protocol.ts'

/**
 * One call of a `Joined`, with the field a conditional read adds to it (`conditional-reads.ts`). Only a server reads it,
 * so it is not in `protocol.ts`, which every client downloads.
 */
const JoinedCall = Schema.Union([
  Schema.TaggedStruct('Invoke', { ...request, ifNoneMatch: Schema.optional(Schema.String) }),
  Schema.TaggedStruct('Stream', streamRequest),
])
export type JoinedCall = typeof JoinedCall.Type

export const decodeJoinedCall = Schema.decodeUnknownResult(JoinedCall)
