import type { KernelShape } from '@notrecode/kernel'
import { Effect, Ref, Schema, Stream } from 'effect'

/** A resolution failure that names an entry this boot did not compose, on the wire or in process. */
const LeftOut = Schema.Struct({ _tag: Schema.Literal('ResolutionError'), kind: Schema.Literals(['UnknownOperation', 'MissingImpl']) })

/** The call reached an operation whose entry, or whose keyed implementation's entry, the narrowed boot left out. */
const reachedLeftOut = (error: unknown): boolean => Schema.is(LeftOut)(error)

/**
 * The same kernel, recording when a call reaches an operation this boot left out. A typed handler calls `invoke` as
 * readily as `invokeEncoded`, so every call form is watched, and a stream records it on its first failure. That is what
 * makes a narrowed one-shot boot safe: the boot that cannot serve the query is replaced by the full one, before a
 * partial answer reaches stdout.
 */
const missedWhen =
  (missed: Ref.Ref<boolean>) =>
  <E>(error: E) =>
    reachedLeftOut(error) ? Ref.set(missed, true) : Effect.void

export const watchedKernel = (kernel: KernelShape, missed: Ref.Ref<boolean>): KernelShape => {
  const note = missedWhen(missed)
  return {
    ...kernel,
    invoke: (operation, input, options) => kernel.invoke(operation, input, options).pipe(Effect.tapError(note)),
    invokeEncoded: (operationId, input, options) => kernel.invokeEncoded(operationId, input, options).pipe(Effect.tapError(note)),
    stream: (operation, input, options) => kernel.stream(operation, input, options).pipe(Stream.tapError(note)),
    streamEncoded: (operationId, input, options) => kernel.streamEncoded(operationId, input, options).pipe(Stream.tapError(note)),
  }
}
