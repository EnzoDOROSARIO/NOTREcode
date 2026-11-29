import { GenerationRejected, InvalidInput, WireError } from '@maocode/kernel'
import { cliCommand } from '@maocode/mcp/cli-naming'
import { Option, Schema } from 'effect'
import { commandTable } from './command-table.ts'

import { CliFailure, type ErrorCode, errorCodes, failure } from '@maocode/cli-plugin'
export { CliFailure, type ErrorCode, errorCodes } from '@maocode/cli-plugin'

/**
 * The command a person types for one operation, so a hint never names the operation id: the hand-written command that
 * stands in for it (`threads.get` → `mao threads show`), else the path the CLI generates from the id (`runs.retry` →
 * `mao runs retry`).
 */
const commandForOperation = (operationId: string): string => {
  const replaced = commandTable.find(entry => entry.replaces?.includes(operationId) === true)
  if (replaced !== undefined) return `mao ${replaced.path}`.trim()
  const handWritten = commandTable.find(entry => entry.target.kind === 'operations' && entry.target.operations.includes(operationId))
  if (handWritten !== undefined) return `mao ${handWritten.path}`.trim()
  return cliCommand(operationId)
}

/**
 * A person's recovery path for input the call could not decode: the command with its flags, then the schema for the
 * JSON form. The operation id alone is the registry's spelling, not something to type.
 */
const inputHint = (error: InvalidInput): string =>
  `Run \`${commandForOperation(error.operationId)} --help\` for the flags it takes; \`mao ops describe ${error.operationId}\` prints the exact input.`

/** Typed operation errors cross the kernel boundary as `OperationFailed`; their hint and message are plain fields. */
const ErrorDetail = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
type ErrorDetail = typeof ErrorDetail.Type

const detailOf = (value: unknown): ErrorDetail | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(ErrorDetail)(value))

const hintOf = (value: unknown): string | undefined => detailOf(value)?.hint

const ScalarFields = Schema.Record(Schema.String, Schema.Unknown)

/** `ThreadNotFound (thread nope)`: a tagged error without a `message` says what went wrong through its tag and fields. */
const describeTagged = (tag: string, value: unknown): string => {
  const fields = Option.getOrElse(Schema.decodeUnknownOption(ScalarFields)(value), () => ({}))
  const parts = Object.entries(fields)
    .filter(([name, field]) => name !== '_tag' && name !== 'hint' && (typeof field === 'string' || typeof field === 'number'))
    .map(([name, field]) => `${name} ${String(field)}`)
  return parts.length === 0 ? tag : `${tag} (${parts.join(', ')})`
}

/**
 * A recovery path is something a person types, and `approvals.setMode` is the registry's spelling of an operation: `mao
 * approvals` refuses it as an unknown group, and a mode lives in config anyway. The fallbacks name the commands that do
 * exist (`mao config set`, `mao runs approve`) for a peer built before the wire carried a `hint`.
 */
const deniedHint =
  'Ask a person to change the guard, or set the mode this run needs with `mao config set approvals.mode <ask|auto-edit|full-access> --thread <thread-id>`.'

const approvalHint =
  'Approve the parked call with `mao runs approve <run-id>`, or re-run with --permission-mode auto-edit (or --yes) and keep it for the thread with `mao config set approvals.mode auto-edit --thread <thread-id>`.'

/** A tagged error without a `message` field still has the empty `Error.message`; its fields then say what went wrong. */
const messageOf = (value: unknown): string => {
  const detail = detailOf(value)
  const message = detail?.message
  if (message !== undefined && message.length > 0) return message
  if (detail?._tag !== undefined) return describeTagged(detail._tag, value)
  return JSON.stringify(value) ?? String(value)
}

/** Domain errors name themselves: `ThreadNotFound`, `RunNotFound`, `AgentNotFound` are a missing target (exit 4). */
const codeOfTag = (tag: string | undefined): ErrorCode => {
  if (tag === undefined) return 'operation_failed'
  if (tag.endsWith('NotFound')) return 'not_found'
  if (tag === 'InvalidConfig' || tag === 'PluginConfigInvalid') return 'config_invalid'
  if (tag === 'GenerationRejected') return 'not_applied'
  return 'operation_failed'
}

/**
 * An operation this generation never registered is usually a plugin that is disabled or whose file did not load, so the
 * hint names that plugin and the two commands that bring it back: the operation's own group is the plugin id in every
 * first-party and documented plugin (`hello.greet` → `hello`).
 */
const unknownOperationHint = (operationId: string): string => {
  const at = operationId.indexOf('.')
  const plugin = at > 0 ? operationId.slice(0, at) : undefined
  return plugin === undefined
    ? 'Run `mao ops` to list the operations this installation provides.'
    : `Enable the plugin that serves ${operationId} (mao plugins enable ${plugin}); if it is on already, mao plugins history says what its file did and mao plugins update ${plugin} reinstalls it. \`mao ops\` lists what this installation provides.`
}

/**
 * The kernel and transports put the recovery path on the wire error (`hint`); the CLI keeps its own wording only where a
 * `mao` command says it better (unknown operations, input that fails the operation's Schema at the boundary).
 */
const renderWireError = (error: WireError): CliFailure => {
  switch (error._tag) {
    case 'OperationDenied':
      return failure(`${error.operationId} was refused by ${error.by}: ${error.reason}`, error.hint ?? deniedHint)
    case 'ApprovalRequired':
      return failure(`${error.operationId} needs approval from ${error.by}: ${error.reason}`, error.hint ?? approvalHint)
    case 'ResolutionError':
      return failure(
        `${error.operationId}: ${error.kind} — ${error.message}`,
        error.kind === 'UnknownOperation'
          ? unknownOperationHint(error.operationId)
          : (error.hint ?? `Check the plugins that provide ${error.operationId} (${error.involved.join(', ') || 'none loaded'}).`),
        error.kind === 'UnknownOperation' ? 'not_found' : 'operation_failed',
      )
    case 'InvalidInput':
      return failure(
        `invalid input for ${error.operationId}: ${error.message}`,
        error.message.includes('streamEncoded')
          ? `Use \`mao ops watch ${error.operationId} [json]\` for a streaming operation.`
          : error.by === 'boundary' || error.hint === undefined
            ? inputHint(error)
            : error.hint,
        'invalid_value',
      )
    case 'PlanDrift':
      return failure(
        `the run was pinned on different plugins (expected ${error.expected}, found ${error.actual})`,
        error.hint ?? `Reinstall the removed plugins (${error.removed.join(', ') || 'none named'}), or resume on the current plugins.`,
      )
    case 'OperationFailed':
      return failure(
        `${error.operationId} failed: ${messageOf(error.error)}`,
        hintOf(error.error) ?? error.hint ?? 'Fix the input or the environment the operation needs, then retry.',
        codeOfTag(detailOf(error.error)?._tag),
      )
  }
}

/**
 * A rejected plugin generation is the whole `errors` list, and its promise is that each entry carries its own hint: a
 * reader who sees only `GenerationRejected` cannot fix anything, so both the message and the hint enumerate them.
 */
const renderRejected = (error: GenerationRejected): CliFailure =>
  failure(
    error.errors.length === 0 ? 'the plugin generation was rejected' : error.message,
    [...error.errors.map(each => `${each.operationId}: ${each.hint ?? each.message}`), error.hint ?? 'Fix each resolution error above, then retry.'].join('\n'),
    'not_applied',
  )

/**
 * A command that names its operation (generated ones, `mao <group> <verb>`) says what failed without repeating the
 * operation id: `ThreadNotFound (thread nope)`, as the hand-written commands it replaced did. `ops run` keeps the id.
 */
const renderCommandError = (error: WireError): CliFailure =>
  error._tag === 'OperationFailed'
    ? failure(
        messageOf(error.error),
        hintOf(error.error) ?? error.hint ?? 'Fix the input or the environment the operation needs, then retry.',
        codeOfTag(detailOf(error.error)?._tag),
      )
    : renderWireError(error)

/** Narrow an unknown thrown value for main's last-resort renderer. */
const isCliFailure = Schema.is(CliFailure)

const isWireError = Schema.is(WireError)

/**
 * Renders any call failure: a kernel wire error, an operation's own typed error (every contract error carries a
 * `hint`), or whatever else escaped. The CLI never prints a bare stack for an expected failure.
 */
const renderError = (error: unknown): CliFailure => {
  if (isCliFailure(error)) return error
  if (Schema.is(GenerationRejected)(error)) return renderRejected(error)
  if (isWireError(error)) return renderWireError(error)
  const hint = hintOf(error)
  const code = codeOfTag(detailOf(error)?._tag)
  if (hint !== undefined) return failure(messageOf(error), hint, code)
  if (error instanceof Error) return failure(error.message, 'Run the command with `--help`, or `mao ops` to see what is available.', code)
  return failure(String(error), 'Run the command with `--help`, or `mao ops` to see what is available.', code)
}

const exitCodeOf = (error: CliFailure): number => errorCodes[error.code]

/** The `--json` failure document (plan 13 decision 2): written to stderr, so stdout only ever holds a result. */
const envelope = (error: CliFailure) => ({ schemaVersion: 1, ok: false, error: { code: error.code, message: error.message, hint: error.hint } })

/** One export for the boundary: build, detect, render and classify command failures. */
export const cliErrors = { envelope, exitCodeOf, failure, isCliFailure, renderCommandError, renderError, renderWireError }
