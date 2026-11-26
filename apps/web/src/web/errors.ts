import { Option, Schema } from 'effect'

const ErrorShape = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
})

/**
 * One line for a failed operation: the error's own tag and message, with its recovery hint when it carries one.
 * Wire errors, typed operation errors and transport errors all end up here, so the UI never shows `[object Object]`.
 * A wire error may carry an empty `message` beside its `reason` (a `Schema.TaggedError` without one), so the first
 * non-empty of the two wins.
 */
export const describeError = (error: unknown): string => {
  const decoded = Schema.decodeUnknownOption(ErrorShape)(error)
  if (Option.isNone(decoded)) return 'Request failed; retry, or reload the page.'
  const detail = decoded.value
  const text = [detail.message, detail.reason].find(candidate => candidate !== undefined && candidate.trim() !== '') ?? 'failed'
  return detail.hint === undefined ? `${detail._tag}: ${text}` : `${detail._tag}: ${text} — ${detail.hint}`
}
