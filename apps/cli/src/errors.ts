import { GenerationRejected, InvalidInput, WireError } from '@maocode/kernel'
import { cliCommand } from '@maocode/runtime-contracts/cli-naming'
import { Cause, Option, Schema } from 'effect'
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
  /** What the link points at: an `OperationFailed`'s payload, or a thrown error's own `cause`. */
  error: Schema.optionalKey(Schema.Unknown),
  cause: Schema.optionalKey(Schema.Unknown),
})
type ErrorDetail = typeof ErrorDetail.Type

const detailOf = (value: unknown): ErrorDetail | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(ErrorDetail)(value))

const hintOf = (value: unknown): string | undefined => detailOf(value)?.hint

const ScalarFields = Schema.Record(Schema.String, Schema.Unknown)

/**
 * A failure says its thing once, on one line: a message that reached the CLI as a cause dump (`Cause.pretty` of three
 * nested failures that all say the same) or as a Schema issue with its own indented lines is the same sentence with
 * line breaks in it, and a person reads one sentence.
 */
const oneSentence = (text: string): string => {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
  const distinct = lines.filter((line, index) => lines.indexOf(line) === index)
  return distinct.length === 0 ? text.trim() : distinct.join(' — ')
}

/**
 * The chain a failure carries its causes on: an Effect `Cause` collapsed to the failure it holds, an `OperationFailed`'s
 * `error`, a thrown error's `cause`. A renderer that reads the whole chain prints each distinct sentence once, where
 * reading only the outermost link used to print the same message three times (TRACKER G6).
 */
const chainOf = (value: unknown): ReadonlyArray<unknown> => {
  const chain: Array<unknown> = []
  let current: unknown = Cause.isCause(value) ? Option.getOrElse(Cause.findErrorOption(value), () => Cause.squash(value)) : value
  while (current !== undefined && current !== null && chain.length < 8 && !chain.includes(current)) {
    chain.push(current)
    current = detailOf(current)?.error ?? detailOf(current)?.cause
  }
  return chain
}

/** `effect` names every decode failure `SchemaError` (`ParseError` before it was renamed). */
const isParseTag = (tag: string | undefined): boolean => tag === 'SchemaError' || tag === 'ParseError'

/** A decode failure anywhere in the chain: the call got an answer, and this generation cannot read it. */
const isParseFailure = (value: unknown): boolean => chainOf(value).some(link => isParseTag(detailOf(link)?._tag))

/**
 * The plugin that serves one operation, as the exposed manifest's `origin` records it. The operation id is no source for
 * it: `agent.tools` belongs to the `agent-loop` plugin, and `mao plugins update agent` names nothing.
 */
interface OperationOrigin {
  readonly plugin: string
  readonly kind: 'builtin' | 'installed' | 'hot'
}

/** Every owner one exposed table records, keyed by operation id. */
type OperationOwners = ReadonlyMap<string, OperationOrigin>

/** The owners an exposed table declares, for the arming below: the one place a plugin field is read off a manifest. */
const ownersOf = (operations: ReadonlyArray<{ readonly operation: string; readonly origin?: OperationOrigin }>): OperationOwners =>
  new Map(operations.flatMap(entry => (entry.origin === undefined ? [] : [[entry.operation, entry.origin] as const])))

/** The sentence for an answer nobody can decode: it names the operation, never the schema node that rejected it. */
const unreadable = (operationId?: string): string =>
  operationId === undefined ? 'the answer could not be read' : `${operationId} got an answer it could not read`

/**
 * A shape the CLI could not read is a version disagreement between two programs, said as such. The recovery path names
 * the plugin the manifest says serves the operation — `mao upgrade` for one of maocode's own, `mao plugins update` for an
 * installed one — and, when this invocation read no manifest, only `mao doctor`, which is true whatever the answer was.
 */
const unreadableHint = (operationId: string | undefined): string => {
  const owner = operationId === undefined ? undefined : invocation.owners?.get(operationId)
  if (operationId === undefined || owner === undefined) {
    return operationId === undefined
      ? 'Run `mao doctor` to see which plugin versions this installation reads, then retry the command.'
      : `Run \`mao doctor\` to see which plugin serves ${operationId} and which versions this installation reads, then retry the command.`
  }
  return owner.kind === 'builtin'
    ? `Update maocode (\`mao upgrade\`): ${operationId} comes from its built-in ${owner.plugin} plugin. If that does not change it, \`mao doctor\` says which versions answered.`
    : `Update the plugin that serves ${operationId} (\`mao plugins update ${owner.plugin}\`); if that does not change it, \`mao doctor\` says which versions answered.`
}

/**
 * One diagnostic line per link of the chain — `tag:` for the failure itself, `cause:` for each level under it. What a
 * maintainer needs and a person must never read unasked: `--verbose` is the only way here.
 */
const chainLines = (value: unknown): ReadonlyArray<string> => {
  const lines: Array<string> = []
  // The frame is the kernel's, the failure inside it is the operation's own typed error, and that is what a maintainer needs the tag of.
  const frame = detailOf(value)
  const root = frame?._tag === 'OperationFailed' && frame.error !== undefined ? frame.error : value
  for (const [depth, link] of chainOf(root).entries()) {
    const detail = detailOf(link)
    const tag = detail?._tag ?? (link instanceof Error ? link.name : undefined)
    if (tag === undefined) continue
    const said = detail?.message === undefined ? '' : oneSentence(detail.message)
    lines.push(lines.length === 0 && depth === 0 ? `tag: ${tag}` : `cause: ${tag}${said.length === 0 ? '' : `: ${said}`}`)
  }
  return lines
}

/** What decides how a failure prints: the CLI's own `--verbose` setting, and the owners this invocation read. */
interface RenderOptions {
  readonly verbose?: boolean | undefined
  /** `undefined` clears what an earlier arming recorded, which is what a test of the quiet path wants. */
  readonly owners?: OperationOwners | undefined
}

/**
 * How this invocation prints its failures. The renderer runs where the failure happens — a command maps its failure
 * through `cliErrors.renderError` before the printer ever holds it — so neither can be passed at the printing site alone:
 * `runMain` reads `CliSettings.verbose` once and `runCli` hands over the owners of the manifest it read, both before the
 * command runs, and every render of the process then prints the same shape. An option a caller passes still wins.
 */
let invocation: RenderOptions = {}

const armInvocation = (options: RenderOptions): void => {
  invocation = { ...options }
}

const printing = (options: RenderOptions = {}): RenderOptions => ({ ...invocation, ...options })

/** Arms how this invocation prints its failures; the failure printer calls it once, before the command runs. */
const printWith = (options: RenderOptions): void => {
  invocation = { ...invocation, ...options }
}

/** The one place the internals are added, under the recovery path, so every failure stays plain by default. */
const withDetail = (error: CliFailure, lines: ReadonlyArray<string>, options: RenderOptions): CliFailure =>
  options.verbose !== true || lines.length === 0 ? error : failure(error.message, `${error.hint}\n${lines.join('\n')}`, error.code)

/** `ThreadNotFound (thread nope)`: a tagged error without a `message` says what went wrong through its tag and fields. */
const describeTagged = (tag: string, value: unknown): string => {
  const fields = Option.getOrElse(Schema.decodeUnknownOption(ScalarFields)(value), () => ({}))
  const parts = Object.entries(fields)
    .filter(([name, field]) => name !== '_tag' && name !== 'hint' && (typeof field === 'string' || typeof field === 'number'))
    .map(([name, field]) => `${name} ${String(field)}`)
  return parts.length === 0 ? tag : `${tag} (${parts.join(', ')})`
}

/**
 * A tag with no message still has to read as a sentence. `UnknownOperation` is the kernel's kind for an operation this
 * generation never registered — a plugin that is off, or whose file did not load — while `describeTagged` keeps the shape
 * a command already names a missing target with (`ThreadNotFound (thread nope)`).
 */
const plainTag = (tag: string, value: unknown): string => {
  if (tag !== 'UnknownOperation') return describeTagged(tag, value)
  const fields: Record<string, unknown> = Option.getOrElse(Schema.decodeUnknownOption(ScalarFields)(value), () => ({}))
  const operationId = fields['operationId']
  return typeof operationId === 'string'
    ? `${operationId} is not an operation this installation provides`
    : 'that operation is not provided by this installation'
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

/** A value nothing named prints as its own JSON rather than `[object Object]`; a cycle prints as the tag it lacks. */
const jsonOf = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return 'an unreadable value'
  }
}

/** A tagged error without a `message` field still has the empty `Error.message`; its fields then say what went wrong. */
const messageOf = (value: unknown): string => {
  const chain = chainOf(value)
  for (const link of chain) {
    const message = detailOf(link)?.message
    if (message !== undefined && oneSentence(message).length > 0) return oneSentence(message)
  }
  for (const link of chain) {
    const tag = detailOf(link)?._tag
    if (tag !== undefined) return plainTag(tag, link)
  }
  if (value instanceof Error) return oneSentence(value.message).length > 0 ? oneSentence(value.message) : value.name
  return typeof value === 'string' ? oneSentence(value) : oneSentence(jsonOf(value))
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
 * `mao` command says it better (unknown operations, input that fails the operation's Schema at the boundary, an answer
 * this generation cannot decode).
 */
const renderWireError = (error: WireError): CliFailure => {
  switch (error._tag) {
    case 'OperationDenied':
      return failure(oneSentence(`${error.operationId} was refused by ${error.by}: ${error.reason}`), error.hint ?? deniedHint)
    case 'ApprovalRequired':
      return failure(oneSentence(`${error.operationId} needs approval from ${error.by}: ${error.reason}`), error.hint ?? approvalHint)
    case 'ResolutionError':
      return failure(
        oneSentence(`${error.operationId}: ${error.kind} — ${error.message}`),
        error.kind === 'UnknownOperation'
          ? unknownOperationHint(error.operationId)
          : (error.hint ?? `Check the plugins that provide ${error.operationId} (${error.involved.join(', ') || 'none loaded'}).`),
        error.kind === 'UnknownOperation' ? 'not_found' : 'operation_failed',
      )
    case 'InvalidInput':
      return failure(
        oneSentence(`invalid input for ${error.operationId}: ${error.message}`),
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
      return isParseFailure(error.error)
        ? failure(unreadable(error.operationId), unreadableHint(error.operationId), codeOfTag(detailOf(error.error)?._tag))
        : failure(
            oneSentence(`${error.operationId} failed: ${messageOf(error.error)}`),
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
 * operation id: `ThreadNotFound (thread nope)`, as the hand-written commands it replaced did. `ops run` keeps the id. A
 * decode failure still names the operation, because "an answer it could not read" says nothing without the caller.
 */
const renderCommandError = (error: WireError): CliFailure =>
  error._tag === 'OperationFailed'
    ? isParseFailure(error.error)
      ? failure(unreadable(error.operationId), unreadableHint(error.operationId), codeOfTag(detailOf(error.error)?._tag))
      : failure(
          oneSentence(messageOf(error.error)),
          hintOf(error.error) ?? error.hint ?? 'Fix the input or the environment the operation needs, then retry.',
          codeOfTag(detailOf(error.error)?._tag),
        )
    : renderWireError(error)

/** Narrow an unknown thrown value for main's last-resort renderer. */
const isCliFailure = Schema.is(CliFailure)

const isWireError = Schema.is(WireError)

/** The last-resort recovery path for a failure that carries none of its own. */
const genericHint = 'Run the command with `--help`, or `mao ops` to see what is available.'

/**
 * Renders any call failure: a kernel wire error, an operation's own typed error (every contract error carries a
 * `hint`), or whatever else escaped. The CLI never prints a bare stack for an expected failure, and never an internal
 * name: one sentence says what went wrong, the hint says what to do next, and only `--verbose` adds the tag and the
 * cause chain under the recovery path.
 */
const renderError = (error: unknown, options: RenderOptions = {}): CliFailure => {
  if (isCliFailure(error)) return error
  const print = printing(options)
  const internals = print.verbose === true ? chainLines(error) : []
  if (Schema.is(GenerationRejected)(error)) return withDetail(renderRejected(error), internals, print)
  if (isWireError(error)) return withDetail(renderWireError(error), internals, print)
  const hint = hintOf(error)
  const code = codeOfTag(detailOf(error)?._tag)
  if (isParseFailure(error)) return withDetail(failure(unreadable(), unreadableHint(undefined), code), internals, print)
  if (hint !== undefined) return withDetail(failure(messageOf(error), hint, code), internals, print)
  return withDetail(failure(messageOf(error), genericHint, code), internals, print)
}

const exitCodeOf = (error: CliFailure): number => errorCodes[error.code]

/** The `--json` failure document (plan 13 decision 2): written to stderr, so stdout only ever holds a result. */
const envelope = (error: CliFailure) => ({ schemaVersion: 1, ok: false, error: { code: error.code, message: error.message, hint: error.hint } })

/** One export for the boundary: build, detect, render and classify command failures. */
export const cliErrors = {
  armInvocation,
  envelope,
  exitCodeOf,
  failure,
  isCliFailure,
  ownersOf,
  printWith,
  renderCommandError,
  renderError,
  renderWireError,
}
