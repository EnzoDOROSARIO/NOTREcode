import { WireError } from '@maocode/kernel'
import { Option, Schema } from 'effect'

/** A failure a person can act on: the message says what went wrong, the hint says what to do next. */
export class CliFailure extends Schema.TaggedError<CliFailure>()('CliFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const failure = (message: string, hint: string) => new CliFailure({ message, hint })

/** Typed operation errors cross the kernel boundary as `OperationFailed`; their hint and message are plain fields. */
const ErrorDetail = Schema.Struct({ message: Schema.optionalKey(Schema.String), hint: Schema.optionalKey(Schema.String) })
type ErrorDetail = typeof ErrorDetail.Type

const detailOf = (value: unknown): ErrorDetail | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(ErrorDetail)(value))

const hintOf = (value: unknown): string | undefined => detailOf(value)?.hint

/** A tagged error without a `message` field still has the empty `Error.message`; its fields then say what went wrong. */
const messageOf = (value: unknown): string => {
  const message = detailOf(value)?.message
  return message === undefined || message.length === 0 ? (JSON.stringify(value) ?? String(value)) : message
}

const renderWireError = (error: WireError): CliFailure => {
  switch (error._tag) {
    case 'OperationDenied':
      return failure(
        `${error.operationId} was refused by ${error.by}: ${error.reason}`,
        'Ask a person to approve the call, or change the approval mode with `approvals.setMode`.',
      )
    case 'ApprovalRequired':
      return failure(
        `${error.operationId} needs approval from ${error.by}: ${error.reason}`,
        'Approve it from the run (`mao runs approve <id>`), or lower the approval mode with `approvals.setMode`.',
      )
    case 'ResolutionError':
      return failure(
        `${error.operationId}: ${error.kind} — ${error.message}`,
        error.kind === 'UnknownOperation'
          ? 'Run `mao ops` to list the operations this installation provides.'
          : `Check the plugins that provide ${error.operationId} (${error.involved.join(', ') || 'none loaded'}).`,
      )
    case 'InvalidInput':
      return failure(
        `invalid input for ${error.operationId}: ${error.message}`,
        error.message.includes('streamEncoded')
          ? `Use \`mao op watch ${error.operationId} [json]\` for a streaming operation.`
          : `Pass JSON matching the ${error.operationId} input schema; run \`mao ops\` to list operations.`,
      )
    case 'PlanDrift':
      return failure(
        `the run was pinned on different plugins (expected ${error.expected}, found ${error.actual})`,
        `Reinstall the removed plugins (${error.removed.join(', ') || 'none named'}), or resume on the current plugins.`,
      )
    case 'OperationFailed':
      return failure(
        `${error.operationId} failed: ${messageOf(error.error)}`,
        hintOf(error.error) ?? 'Fix the input or the environment the operation needs, then retry.',
      )
  }
}

/** Narrow an unknown thrown value for main's last-resort renderer. */
const isCliFailure = Schema.is(CliFailure)

const isWireError = Schema.is(WireError)

/**
 * Renders any call failure: a kernel wire error, an operation's own typed error (every contract error carries a
 * `hint`), or whatever else escaped. The CLI never prints a bare stack for an expected failure.
 */
const renderError = (error: unknown): CliFailure => {
  if (isWireError(error)) return renderWireError(error)
  const hint = hintOf(error)
  if (hint !== undefined) return failure(messageOf(error), hint)
  if (error instanceof Error) return failure(error.message, 'Run the command with `--help`, or `mao ops` to see what is available.')
  return failure(String(error), 'Run the command with `--help`, or `mao ops` to see what is available.')
}

/** One export for the boundary: build, detect and render command failures. */
export const cliErrors = { failure, isCliFailure, renderError, renderWireError }
