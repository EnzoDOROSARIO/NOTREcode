import { Effect, Option, Schema, type SchemaIssue } from 'effect'
import { Codecs } from './codecs.ts'
import { ApprovalRequired, InvalidInput, type InvokeError, OperationDenied, OperationFailed, PlanDrift, ResolutionError, type WireError } from './errors.ts'
import { errorHints } from './hints.ts'
import type { AnyOperation } from './operation.ts'

/** The issues one issue wraps: none for a leaf. */
const childrenOf = (issue: SchemaIssue.Issue): ReadonlyArray<SchemaIssue.Issue> => {
  if (issue._tag === 'Composite' || issue._tag === 'AnyOf') return issue.issues
  if (issue._tag === 'Pointer' || issue._tag === 'Filter' || issue._tag === 'Encoding') return [issue.issue]
  return []
}

/** The first argument path a Schema issue tree points at, if any (`['city']`). */
const firstPath = (issue: SchemaIssue.Issue, prefix: ReadonlyArray<string> = []): ReadonlyArray<string> | undefined => {
  if (issue._tag === 'Pointer') {
    const path = [...prefix, ...issue.path.map(key => String(key))]
    return firstPath(issue.issue, path) ?? (path.length > 0 ? path : undefined)
  }
  const children = childrenOf(issue)
  if (children.length === 0) return prefix.length > 0 ? prefix : undefined
  for (const child of children) {
    const found = firstPath(child, prefix)
    if (found !== undefined) return found
  }
  return undefined
}

const MaxLengthFilter = Schema.Struct({
  annotations: Schema.Struct({
    representation: Schema.Struct({
      id: Schema.Literal('effect/schema/isMaxLength'),
      payload: Schema.Struct({ maxLength: Schema.Number }),
    }),
  }),
})
const decodeMaxLengthFilter = Schema.decodeUnknownOption(MaxLengthFilter)
const decodeJson = Schema.decodeUnknownOption(Schema.Json)

const maxLengthOf = (issue: SchemaIssue.Issue): number | undefined => {
  if (issue._tag === 'Filter') {
    const decoded = decodeMaxLengthFilter(issue.filter)
    if (Option.isSome(decoded)) return decoded.value.annotations.representation.payload.maxLength
  }
  for (const child of childrenOf(issue)) {
    const found = maxLengthOf(child)
    if (found !== undefined) return found
  }
  return undefined
}

const isJsonArray = (value: Schema.Json): value is ReadonlyArray<Schema.Json> => Array.isArray(value)

const valueAt = (input: Schema.Json, path: ReadonlyArray<string>): Schema.Json | undefined => {
  let current: Schema.Json | undefined = input
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined
    current = isJsonArray(current) ? current[Number(key)] : current[key]
  }
  return current
}

const lengthNote = (issue: SchemaIssue.Issue, path: ReadonlyArray<string> | undefined, input: Option.Option<Schema.Json>): string => {
  if (path === undefined || Option.isNone(input)) return ''
  const maxLength = maxLengthOf(issue)
  if (maxLength === undefined) return ''
  const value = valueAt(input.value, path)
  if (typeof value === 'string') return ` (got ${value.length} characters, limit ${maxLength})`
  if (Array.isArray(value)) return ` (got ${value.length} items, limit ${maxLength})`
  return ''
}

const decodeInput = (operation: AnyOperation, input: unknown) =>
  Schema.decodeUnknownEffect(Codecs.json(operation.input))(input).pipe(
    Effect.mapError(error => {
      const path = firstPath(error.issue)
      return new InvalidInput({
        operationId: operation.id,
        by: 'boundary',
        message: `${error.message}${lengthNote(error.issue, path, decodeJson(input))}`,
        ...(path === undefined ? {} : { path }),
        hint: errorHints.boundaryInput(operation.id),
      })
    }),
  )

/** The encoded form of an operation's output: canonical JSON, which is what every transport reads. */
const encodeOutput = <O>(operation: { readonly output: Schema.Codec<O, unknown> }, output: O): Effect.Effect<Schema.Json> =>
  Schema.encodeUnknownEffect(Codecs.json(operation.output))(output).pipe(Effect.orDie)

/** The kernel's own failures, as a Schema so one check recognizes them and every reader gets the class, not a look-alike. */
const KernelErrors = Schema.Union([OperationDenied, ApprovalRequired, ResolutionError, InvalidInput, PlanDrift])

const isKernelError = (error: unknown): error is InvokeError => Schema.is(KernelErrors)(error)

/** What a tagged error says about itself, whichever Schema declared it: its tag and its message. */
const TaggedDefect = Schema.Struct({ _tag: Schema.String, message: Schema.optionalKey(Schema.String) })

/**
 * An error an operation never declared: its tag and message cross as JSON, so a reader switches on `_tag` instead of
 * receiving `String(error)`, which kept the tag and dropped the message's own fields.
 */
const undeclaredError = (error: unknown): Schema.Json =>
  Option.match(Schema.decodeUnknownOption(TaggedDefect)(error), {
    onNone: () => ({ message: String(error) }),
    onSome: tagged => ({ _tag: tagged._tag, message: tagged.message ?? String(error) }),
  })

const ErrorHint = Schema.Struct({ hint: Schema.optionalKey(Schema.String) })

/** An operation's own error usually names its recovery path; the wire envelope repeats it so every reader sees one. */
const hintOf = (encoded: Schema.Json): string | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(ErrorHint)(encoded))?.hint

/** Kernel errors cross as themselves; an operation's own failure is encoded with its error Schema. */
const toWire = (operation: AnyOperation, error: unknown): Effect.Effect<WireError> => {
  if (isKernelError(error)) return Effect.succeed(error)
  const schema = operation.error
  if (!schema) {
    const encoded = undeclaredError(error)
    return Effect.succeed(new OperationFailed({ operationId: operation.id, error: encoded, hint: errorHints.failed(operation.id) }))
  }
  return Schema.encodeUnknownEffect(Codecs.json(schema))(error).pipe(
    Effect.map(encoded => new OperationFailed({ operationId: operation.id, error: encoded, hint: hintOf(encoded) ?? errorHints.failed(operation.id) })),
    Effect.orDie,
  )
}

/**
 * The encoded boundary: transports (CLI JSON, HTTP, WebSocket, MCP, peers) speak JSON, so dates, bigints and options
 * cross as their JSON codec forms. Dispatch never encodes; `invokeEncoded`/`streamEncoded` wrap it with these.
 */
export class EncodedBoundary {
  static readonly decodeInput = decodeInput
  static readonly encodeOutput = encodeOutput
  static readonly toWire = toWire
}
