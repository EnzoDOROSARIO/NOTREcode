import { Cause, Option } from 'effect'
import { CliFailure } from '../errors.ts'

/** One line a person can act on: what went wrong, and the hint that says what to read or change. */
export interface AttachFailureLine {
  readonly message: string
  readonly hint: string
}

const defaultHint = 'Set cli.sharedServer off to always run in-process, or read the slot log under <home>/servers.'

/**
 * The fallback warning's text. A `CliFailure` already carries a message and a recovery path, so it is used verbatim; any
 * other cause is squashed to its message. Never `Cause.pretty`: a stack trace on a terminal tells a person nothing about
 * the one thing they can do, and the QA read exactly that after a restart.
 */
export const attachFailureLine = (cause: Cause.Cause<unknown>): AttachFailureLine => {
  const found = Cause.findErrorOption(cause)
  if (Option.isSome(found) && found.value instanceof CliFailure) return { message: found.value.message, hint: found.value.hint }
  const squashed = Cause.squash(cause)
  const message = squashed instanceof Error ? squashed.message : String(squashed)
  return { message, hint: defaultHint }
}
