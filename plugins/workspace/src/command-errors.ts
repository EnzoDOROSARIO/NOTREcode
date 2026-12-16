import { Schema } from 'effect'
import { JjFailureCause } from './jj-stderr.ts'

/** A jj command failed; `stderr` is jj's message and `hint` says what to check. */
export class JjCommandFailed extends Schema.TaggedError<JjCommandFailed>()('JjCommandFailed', {
  command: Schema.String,
  /** `-1` when JJ never ran (spawn failure or timeout); otherwise its exit code. */
  exitCode: Schema.Int,
  stderr: Schema.String,
  hint: Schema.String,
  /** What `stderr` says went wrong (`explainJjStderr`), when jj ran and said so. */
  kind: Schema.optionalKey(JjFailureCause),
  /** jj's own first error line, which a page shows before `hint`. */
  message: Schema.optionalKey(Schema.String),
}) {}

/** A git command failed; `stderr` is git's message and `hint` says what to check. */
export class GitCommandFailed extends Schema.TaggedError<GitCommandFailed>()('GitCommandFailed', {
  command: Schema.String,
  /** `-1` when git never ran (spawn failure or timeout); otherwise its exit code. */
  exitCode: Schema.Int,
  stderr: Schema.String,
  hint: Schema.String,
}) {}
