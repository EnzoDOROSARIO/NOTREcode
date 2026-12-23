import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { AbsentOperation } from '@notrecode/kernel/kernel-service'
import { kebab } from '@notrecode/runtime-contracts/kebab'
import { Effect, Exit, type FileSystem, Option, type Path, Ref, Schema, Stream } from 'effect'
import { callsOf } from './calls-of.ts'
import { offOwnerOf } from './plugin-state.ts'

/** An operation a narrowed command looked up that its boot left out and no contract names: a defect no plugin can handle. */
class LeftOutOperation extends Schema.TaggedError<LeftOutOperation>()('LeftOutOperation', {
  operationId: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

const leftOut = (operationId: string) =>
  Effect.die(
    new LeftOutOperation({
      operationId,
      message: `${operationId} is not loaded in this quick start`,
      hint: 'Run the command again: the next call starts every plugin.',
    }),
  )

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
const watchedKernel = (kernel: KernelShape, watch: NarrowWatch): KernelShape => {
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

/**
 * Runs one command on a narrowed boot, and stops it when anything it runs looks up an operation this boot left out. An
 * implementation may handle that failure itself (`Effect.option`, a remapped error) and answer with less, so the stop is
 * a defect it cannot handle, and `missed` names the operation: the caller then runs the command on every built-in, or
 * says why it stopped (`./widened.ts`). A query whose implementation catches defects too is stopped when it answers.
 *
 * Two lookups are expected to find nothing and go on: an operation the contract names (`callsOthersById`), because its
 * plugin was loaded if this installation has it, and one whose plugin is off. A write is stopped only when its contract
 * names what it calls: another write keeps running, as stopping it half-way could be worse than what it leaves out.
 */
export const onNarrowed = Effect.fn('cli run narrowed')(function* <A, E, R>(options: {
  readonly kernel: KernelShape
  readonly watch: NarrowWatch
  readonly operations: ReadonlyArray<string>
  readonly use: (kernel: KernelShape) => Effect.Effect<A, E, R>
}): Effect.fn.Return<A, E, R | FileSystem.FileSystem | Path.Path> {
  const { kernel, watch } = options
  yield* Ref.set(watch.entered, true)
  const contracts = new Map((yield* kernel.operations).map(operation => [operation.id, operation]))
  const own = options.operations.flatMap(id => contracts.get(id) ?? [])
  if (!own.every(operation => operation.kind !== 'mutation' || Array.isArray(operation.callsOthersById)))
    return yield* options.use(watchedKernel(kernel, watch))
  const named = new Set(options.operations.flatMap(id => [...(callsOf(id, each => contracts.get(each)) ?? [])]))
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const stop = (operationId: string) =>
    Effect.gen(function* () {
      if (named.has(operationId)) return
      if ((yield* offOwnerOf(operationId.split('.').map(kebab))) !== undefined) return
      yield* Ref.update(watch.missed, first => (Option.isSome(first) ? first : Option.some(operationId)))
      return yield* leftOut(operationId)
    }).pipe(Effect.provideContext(services))
  // `missed` is set before the defect is raised, so an answer that comes back after it was put together without the operation.
  const complete = Effect.flatMap(Ref.get(watch.missed), missed => (Option.isSome(missed) ? leftOut(missed.value) : Effect.void))
  const watched = watchedKernel(kernel, watch)
  const held: KernelShape = {
    ...watched,
    invoke: (operation, input, settings) => Effect.tap(watched.invoke(operation, input, settings), () => complete),
    invokeEncoded: (operationId, input, settings) => Effect.tap(watched.invokeEncoded(operationId, input, settings), () => complete),
  }
  return yield* Effect.provideService(options.use(held), AbsentOperation, stop)
})
