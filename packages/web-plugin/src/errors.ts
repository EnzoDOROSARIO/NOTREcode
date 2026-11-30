import { Option, Schema } from 'effect'

const ErrorShape = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
})

/**
 * What this page can do about a tag, in place of the CLI-shaped hint the server sends. A failure used to open with its
 * internal tag (`TransportError: socket closed`) and go on with a config command nobody reading the thread can run; each
 * entry here is the words for what happened and the one step the page itself offers. A tag no entry covers keeps the
 * server's hint, and `nextStep` covers the rest.
 */
const remedies = new Map([
  // transport lost
  ['TransportError', 'the connection dropped; retry when the dot turns green'],
  ['Disconnected', 'the connection dropped; retry when the dot turns green'],
  ['Unauthenticated', 'the session ended — open a fresh link from `mao web login` on the host'],
  // run gone
  ['RunNotFound', 'send a new message, or ⌘K › Traces to see how it ended'],
  // model missing
  ['AgentModelMissing', 'no model is connected yet — connect one in Settings › Accounts, or run `mao setup` on the host'],
  // permission denied
  ['OperationDenied', 'this install does not allow it; ask the owner to expose it, or ⌘K › Traces to see the refusal'],
  // budget exceeded
  ['BudgetExceeded', 'resume it from the budget chip'],
])

/** The one next step a page always has when nothing else says what to do. */
const nextStep = 'retry, or ⌘K › Traces to see why'

/** A failed call in the page's words: the line to draw, and the wire tag kept apart for `data-error-tag`. */
export interface DescribedError {
  readonly text: string
  readonly tag: string
}

/** A value that is not a wire error at all (a thrown `Error`, a rejected promise): one line, no tag. */
const unfiled: DescribedError = { text: 'Request failed; retry, or reload the page.', tag: '' }

/**
 * A failed operation in the words of the page: what happened, then one step this page can take, and the wire tag beside
 * it so a card can carry the tag as data instead of in the sentence. Wire errors, typed operation errors and transport
 * errors all end up here, so the UI never shows `[object Object]`.
 *
 * A wire error may carry an empty `message` beside its `reason` (a `Schema.TaggedError` without one) and may send only
 * the word `failed`, so the first message-or-reason with words of its own wins and `failed` alone counts as none. A tag
 * in `remedies` has a remedy this page can act on, which replaces the server's CLI-shaped hint: a first turn with no
 * model used to print a config command nobody reading the thread can run.
 */
export const explainError = (error: unknown): DescribedError => {
  const decoded = Schema.decodeUnknownOption(ErrorShape)(error)
  if (Option.isNone(decoded)) return unfiled
  const { _tag: tag, hint } = decoded.value
  const first = [decoded.value.message, decoded.value.reason].find(candidate => candidate !== undefined && candidate.trim() !== '')?.trim()
  const said = first === undefined || first === 'failed' ? '' : first
  const step = remedies.get(tag) ?? (hint?.trim() === '' ? undefined : hint?.trim())
  if (said === '') return { text: step ?? `Something went wrong — ${nextStep}`, tag }
  return { text: step === undefined ? `${said} — ${nextStep}` : `${said} — ${step}`, tag }
}

/** The one line a failure shows: `explainError`'s words, for the callers that render a string. */
export const describeError = (error: unknown): string => explainError(error).text
