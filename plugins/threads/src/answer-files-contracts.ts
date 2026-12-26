import { Schema } from 'effect'
import { maxAttachmentsPerMessage, MessagePart } from './follow-contracts.ts'

/** Only uploaded references can accompany an answer. Keep this projection out of the SDK's thread client. */
const parts = Schema.Union(MessagePart.members).pipe(Schema.toTaggedUnion('_tag'))
export const AnswerFile = parts.cases.AttachmentRef
export const AnswerFiles = Schema.optionalKey(Schema.Array(AnswerFile).check(Schema.isMaxLength(maxAttachmentsPerMessage)))
