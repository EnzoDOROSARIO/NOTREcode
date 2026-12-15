import { Effect, Option, Schema, type SchemaIssue } from 'effect'
import { Codecs } from './codecs.ts'
import { ApprovalRequired, InvalidInput, type InvokeError, OperationDenied, OperationFailed, PlanDrift, ResolutionError, type WireError } from './errors.ts'
import { errorHints } from './hints.ts'
import type { AnyOperation } from './operation.ts'

/** The first argument path a Schema issue tree points at, if any (`['city']`). */
const firstPath = (issue: SchemaIssue.Issue, prefix: ReadonlyArray<string> = []): ReadonlyArray<string> | undefined => {
  switch (issue._tag) {
    case 'Pointer': {
      const path = [...prefix, ...issue.path.map(key => String(key))]
      return firstPath(issue.issue, path) ?? (path.length > 0 ? path : undefined)
    }
    case 'Composite':
    case 'AnyOf': {
      for (const child of issue.issues) {
        const found = firstPath(child, prefix)
        if (found !== undefined) return found
      }
      return undefined
    }
    case 'Filter':
    case 'Encoding':
      return firstPath(issue.issue, prefix)
    default:
      return prefix.length > 0 ? prefix : undefined
  }
}

const MaxLengthFilter = Schema.Struct({
  annotations: Schema.Struct({
    representation: Schema.Struct({
      id: Schema.Literal('effect/schema/isMaxLength'),
      payload: Schema.Struct({ maxLength: Schema.Number }),
    }),
  }),
})
const RecordOfUnknown = Schema.Record(Schema.String, Schema.Unknown)

const maxLengthOf = (issue: SchemaIssue.Issue): number | undefined => {
  switch (issue._tag) {
    case 'Filter': {
      const decoded = Schema.decodeUnknownOption(MaxLengthFilter)(issue.filter)
      if (Option.isSome(decoded)) return decoded.value.annotations.representation.payload.maxLength
      return maxLengthOf(issue.issue)
    }
    case 'Composite':
    case 'AnyOf': {
      for (const child of issue.issues) {
        const found = maxLengthOf(child)
        if (found !== undefined) return found
      }
      return undefined
    }
    case 'Pointer':
    case 'Encoding':
      return maxLengthOf(issue.issue)
    default:
      return undefined
  }
}

const valueAt = (input: unknown, path: ReadonlyArray<string>): unknown => {
  let current = input
  for (const key of path) {
    if (Array.isArray(current)) {
      const index = Number(key)
      current = Number.isInteger(index) ? current[index] : undefined
      continue
    }
    const record = Option.getOrUndefined(Schema.decodeUnknownOption(RecordOfUnknown)(current))
    if (record === undefined) return undefined
    current = record[key]
  }
  return current
}

const lengthNote = (issue: SchemaIssue.Issue, path: ReadonlyArray<string> | undefined, input: unknown): string => {
  if (path === undefined) return ''
  const maxLength = maxLengthOf(issue)
  if (maxLength === undefined) return ''
  const value = valueAt(input, path)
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
        message: `${error.message}${lengthNote(error.issue, path, input)}`,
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
