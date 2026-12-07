import { Schema } from 'effect'

/** An archive that is not a readable maocode backup; the hint says which file to pass instead. */
export class ArchiveInvalid extends Schema.TaggedError<ArchiveInvalid>()('ArchiveInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}
