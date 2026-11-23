import { type AnyOperation, isStreamingOperation, Kernel } from '@maocode/kernel'
import { Effect, Schema, Stream } from 'effect'
import { threadsList } from './threads-plugin.ts'

export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const usage = 'usage: mao ops | mao threads list | mao op run <operationId> [json]'

const describeOperation = (operation: AnyOperation): string => `${operation.id}\t${operation.kind}\t${operation.description ?? ''}`

const Json = Schema.fromJsonString(Schema.Unknown)
const parseJson = Schema.decodeUnknownEffect(Json)
const printJson = Schema.encodeUnknownEffect(Json)

const invalidInput = (operationId: string, message: string) =>
  new UsageError({ message: `invalid input for ${operationId}: ${message}`, hint: `pass JSON matching the ${operationId} input schema` })

/** The kernel decodes the input, calls by kind and encodes the output; the CLI only parses argv JSON and adds hints. */
const runOperation = Effect.fn('mao.op.run')(
  function* (operationId: string, json: string) {
    const kernel = yield* Kernel
    const operation = yield* kernel
      .operation(operationId)
      .pipe(Effect.mapError(() => new UsageError({ message: `unknown operation ${operationId}`, hint: 'run `mao ops` to list registered operations' })))
    const input = yield* parseJson(json).pipe(Effect.mapError(error => invalidInput(operationId, error.message)))
    const outputs = isStreamingOperation(operation)
      ? Array.from(yield* Stream.runCollect(kernel.streamEncoded(operationId, input)))
      : [yield* kernel.invokeEncoded(operationId, input)]
    return yield* Effect.forEach(outputs, output => printJson(output))
  },
  Effect.catchTag('InvalidInput', error => Effect.fail(invalidInput(error.operationId, error.message))),
)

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
