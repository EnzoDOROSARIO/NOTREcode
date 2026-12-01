import { Effect, Option, Schema } from 'effect'
import { Codecs } from './codecs.ts'
import { ApprovalRequired, InvalidInput, type InvokeError, OperationDenied, OperationFailed, PlanDrift, ResolutionError, type WireError } from './errors.ts'
import { errorHints } from './hints.ts'
import type { AnyOperation } from './operation.ts'

const decodeInput = (operation: AnyOperation, input: unknown) =>
  Schema.decodeUnknownEffect(Codecs.json(operation.input))(input).pipe(
    Effect.mapError(
      error => new InvalidInput({ operationId: operation.id, by: 'boundary', message: error.message, hint: errorHints.boundaryInput(operation.id) }),
    ),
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
