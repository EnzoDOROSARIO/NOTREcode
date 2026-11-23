import { Schema } from 'effect'

/** What a waiting body does with a rejection: fail the run (default) or return it to the body. */
export const ApprovalMode = Schema.Literals(['fail', 'return'])
export type ApprovalMode = typeof ApprovalMode.Type

/** A human's answer to a persisted approval wait, journaled so a replay returns it instead of asking again. */
export const ApprovalDecision = Schema.Union([
  Schema.TaggedStruct('Approved', { by: Schema.String }),
  Schema.TaggedStruct('Rejected', { by: Schema.String, reason: Schema.optionalKey(Schema.String) }),
])
export type ApprovalDecision = typeof ApprovalDecision.Type
