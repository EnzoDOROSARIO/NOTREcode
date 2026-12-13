import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Exit, Option, Ref, Schema, Stream } from 'effect'

/** A resolution failure that names an entry this boot did not compose, on the wire or in process. */
const LeftOut = Schema.Struct({
  _tag: Schema.Literal('ResolutionError'),
  kind: Schema.Literals(['UnknownOperation', 'MissingImpl']),
  operationId: Schema.String,
})

/** The operation a failure says this boot left out, when it says one. */
const leftOutOf = (error: unknown): Option.Option<string> => Option.map(Schema.decodeUnknownOption(LeftOut)(error), left => left.operationId)

/**
 * What a narrowed boot saw while it served one command: whether the command started, the first operation it reached that
 * the boot left out, and whether a write had begun by then. A write that began may have changed something, so the
 * command is not run again on every built-in: that would make the write twice.
 */
export interface NarrowWatch {
  readonly entered: Ref.Ref<boolean>
  readonly missed: Ref.Ref<Option.Option<string>>
  readonly wrote: Ref.Ref<boolean>
}

export const narrowWatch: Effect.Effect<NarrowWatch> = Effect.all({
  entered: Ref.make(false),
  missed: Ref.make(Option.none<string>()),
  wrote: Ref.make(false),
})

/**
 * The same kernel, recording when a call reaches an operation this boot left out. A typed handler calls `invoke` as
 * readily as `invokeEncoded`, so every call form is watched, and a stream records it on its first failure. That is what
 * makes a narrowed one-shot boot safe: the boot that cannot serve the call is replaced by the full one, before a partial
 * answer reaches stdout, unless a mutation had begun. A mutation begins unless it failed because it is itself left out.
 */
export const watchedKernel = (kernel: KernelShape, watch: NarrowWatch): KernelShape => {
  const note = <E>(error: E): Effect.Effect<void> =>
    Option.match(leftOutOf(error), {
      onNone: () => Effect.void,
      onSome: operation => Ref.update(watch.missed, first => (Option.isSome(first) ? first : Option.some(operation))),
    })
  const began =
    (operationId: string, isMutation: boolean) =>
    <A, E>(exit: Exit.Exit<A, E>): Effect.Effect<void> => {
      if (!isMutation) return Effect.void
      const itself = Exit.isFailure(exit) && Option.getOrUndefined(Option.flatMap(Exit.findErrorOption(exit), leftOutOf)) === operationId
      return itself ? Effect.void : Ref.set(watch.wrote, true)
    }
  return {
    ...kernel,
    invoke: (operation, input, options) =>
      kernel.invoke(operation, input, options).pipe(Effect.tapError(note), Effect.onExit(began(operation.id, operation.kind === 'mutation'))),
    invokeEncoded: (operationId, input, options) =>
      Effect.flatMap(Effect.option(kernel.operation(operationId)), operation =>
        kernel
          .invokeEncoded(operationId, input, options)
          .pipe(Effect.tapError(note), Effect.onExit(began(operationId, Option.isSome(operation) && operation.value.kind === 'mutation'))),
      ),
    stream: (operation, input, options) => kernel.stream(operation, input, options).pipe(Stream.tapError(note)),
    streamEncoded: (operationId, input, options) => kernel.streamEncoded(operationId, input, options).pipe(Stream.tapError(note)),
  }
}
