import { Effect, Schema } from 'effect'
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

const encodeOutput = (operation: AnyOperation, output: unknown) => Schema.encodeUnknownEffect(Codecs.json(operation.output))(output).pipe(Effect.orDie)

const kernelErrorTags = new Set(['OperationDenied', 'ApprovalRequired', 'ResolutionError', 'InvalidInput', 'PlanDrift'])

const isKernelError = (error: unknown): error is InvokeError =>
  typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string' && kernelErrorTags.has(error._tag)

/** An operation's own error usually names its recovery path; the wire envelope repeats it so every reader sees one. */
const hintOf = (encoded: unknown): string | undefined =>
  typeof encoded === 'object' && encoded !== null && 'hint' in encoded && typeof encoded.hint === 'string' ? encoded.hint : undefined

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
