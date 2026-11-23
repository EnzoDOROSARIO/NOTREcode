import { type AnyOperation, Kernel, type OperationDef, type StreamKind, type UnaryKind } from '@maocode/kernel'
import { Effect, Schema, Stream } from 'effect'
import { threadsList } from './threads-plugin.ts'

export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const usage = 'usage: mao ops | mao threads list | mao op run <operationId> [json]'

const describeOperation = (operation: AnyOperation): string => `${operation.id}\t${operation.kind}\t${operation.description ?? ''}`

// The registry erases contracts; these guards restore the kind so the right kernel entry point is called.
const isUnary = (operation: AnyOperation): operation is OperationDef<unknown, unknown, unknown, UnaryKind> =>
  operation.kind === 'query' || operation.kind === 'mutation'
const isStreaming = (operation: AnyOperation): operation is OperationDef<unknown, unknown, unknown, StreamKind> =>
  operation.kind === 'stream' || operation.kind === 'subscription'

// Output values come from the kernel already typed by `operation.output`; the registry erased that type.
const encodeJson = (operation: AnyOperation, value: unknown) => Schema.encodeUnknownEffect(Schema.fromJsonString(operation.output))(value)

const runOperation = Effect.fn('mao.op.run')(function* (operationId: string, json: string) {
  const kernel = yield* Kernel
  const operation = (yield* kernel.operations).find(candidate => candidate.id === operationId)
  if (operation === undefined) {
    return yield* new UsageError({ message: `unknown operation ${operationId}`, hint: 'run `mao ops` to list registered operations' })
  }
  const input = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(operation.input))(json).pipe(
    Effect.mapError(
      error => new UsageError({ message: `invalid input for ${operationId}: ${error.message}`, hint: `pass JSON matching the ${operationId} input schema` }),
    ),
  )
  if (isUnary(operation)) return [yield* encodeJson(operation, yield* kernel.invoke(operation, input))]
  if (!isStreaming(operation)) return yield* new UsageError({ message: `${operationId} has unknown kind`, hint: 'check the plugin that defines it' })
  const elements = yield* Stream.runCollect(kernel.stream(operation, input))
  return yield* Effect.forEach(elements, element => encodeJson(operation, element))
})

/** Maps argv to operations; returns the lines to print. Every behavior goes through the kernel. */
export const runCommand = Effect.fn('mao.command')(function* (args: ReadonlyArray<string>) {
  const kernel = yield* Kernel
  const [command, subcommand, operationId, json] = args
  if (command === 'ops') return (yield* kernel.operations).map(describeOperation)
  if (command === 'threads' && subcommand === 'list') {
    const threads = yield* kernel.invoke(threadsList, {})
    return threads.map(thread => `${thread.id}\t${new Date(thread.createdAt).toISOString()}\t${thread.title}`)
  }
  if (command === 'op' && subcommand === 'run' && operationId !== undefined) return yield* runOperation(operationId, json ?? '{}')
  return yield* new UsageError({ message: `unknown command: ${args.join(' ') || '(none)'}`, hint: usage })
})
