import { Effect, Option, Schema } from 'effect'
import { Codecs } from './codecs.ts'
import { InvalidInput, type InvokeError, OperationFailed, type WireError } from './errors.ts'
import { errorHints } from './hints.ts'
import type { AnyOperation } from './operation.ts'

const decodeInput = (operation: AnyOperation, input: unknown) =>
  Schema.decodeUnknownEffect(Codecs.json(operation.input))(input).pipe(
    Effect.mapError(
      error => new InvalidInput({ operationId: operation.id, by: 'boundary', message: error.message, hint: errorHints.boundaryInput(operation.id) }),
    ),
  )

/** The encoded form of an operation's output: canonical JSON, which is what every transport reads. */
const encodeOutput = <O>(operation: { readonly output: Schema.Codec<O, unknown> }, output: O) =>
  Schema.encodeUnknownEffect(Codecs.json(operation.output))(output).pipe(Effect.orDie)

const kernelErrorTags = new Set(['OperationDenied', 'ApprovalRequired', 'ResolutionError', 'InvalidInput', 'PlanDrift'])

const isKernelError = (error: unknown): error is InvokeError =>
  typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string' && kernelErrorTags.has(error._tag)

const ErrorHint = Schema.Struct({ hint: Schema.optionalKey(Schema.String) })

/** An operation's own error usually names its recovery path; the wire envelope repeats it so every reader sees one. */
const hintOf = (encoded: Schema.Json): string | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(ErrorHint)(encoded))?.hint

/** Kernel errors cross as themselves; an operation's own failure is encoded with its error Schema. */
const toWire = (operation: AnyOperation, error: unknown): Effect.Effect<WireError> => {
  if (isKernelError(error)) return Effect.succeed(error)
  const schema = operation.error
  if (!schema) return Effect.succeed(new OperationFailed({ operationId: operation.id, error: String(error), hint: errorHints.failed(operation.id) }))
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
