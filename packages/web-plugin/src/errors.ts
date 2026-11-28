import { Option, Schema } from 'effect'

const ErrorShape = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
})

/** A tag whose server hint names a CLI step the page cannot run: the remedy the page itself offers replaces it. */
const webRemedies = new Map([['AgentModelMissing', 'no model is connected yet — connect one in Settings › Accounts, or run `mao setup` on the host']])

/**
 * One line for a failed operation: the error's own tag and message, with its recovery hint when it carries one.
 * Wire errors, typed operation errors and transport errors all end up here, so the UI never shows `[object Object]`.
 * A wire error may carry an empty `message` beside its `reason` (a `Schema.TaggedError` without one), so the first
 * non-empty of the two wins. A tag in `webRemedies` has a remedy this page can act on, which replaces the server's
 * CLI-shaped hint: a first turn with no model used to print a config command nobody reading the thread can run.
 */
export const describeError = (error: unknown): string => {
  const decoded = Schema.decodeUnknownOption(ErrorShape)(error)
  if (Option.isNone(decoded)) return 'Request failed; retry, or reload the page.'
  const detail = decoded.value
  const remedy = webRemedies.get(detail._tag)
  if (remedy !== undefined) return `${detail._tag}: ${remedy}`
  const text = [detail.message, detail.reason].find(candidate => candidate !== undefined && candidate.trim() !== '') ?? 'failed'
  return detail.hint === undefined ? `${detail._tag}: ${text}` : `${detail._tag}: ${text} — ${detail.hint}`
}
