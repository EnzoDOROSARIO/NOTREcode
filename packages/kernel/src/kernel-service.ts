import { Context, Effect, type Stream } from 'effect'
import type { GenerationRejected, InvokeError, ResolutionError } from './errors.ts'
import type { PlanExplanation } from './explain.ts'
import type { Invocation } from './invocation.ts'
import type { AnyOperation, OperationDef, StreamKind, UnaryKind } from './operation.ts'
import type { Plugin } from './plugin.ts'

export interface InvokeOptions {
  /** Run on a pinned generation (durable runs). Guards still come from the current generation. */
  readonly pin?: number
}

export interface GenerationInfo {
  readonly id: number
  readonly plugins: ReadonlyArray<{ readonly id: string; readonly version: string }>
  readonly diagnostics: ReadonlyArray<string>
}

export interface Pin {
  readonly generation: number
  readonly release: Effect.Effect<void>
}

export interface KernelShape {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, options?: InvokeOptions) => Effect.Effect<O, E | InvokeError>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I, options?: InvokeOptions) => Stream.Stream<O, E | InvokeError>
  readonly explain: (operation: AnyOperation, invocation?: Invocation) => Effect.Effect<PlanExplanation, ResolutionError>
  readonly operations: Effect.Effect<ReadonlyArray<AnyOperation>>
  readonly generation: Effect.Effect<GenerationInfo>
  readonly generations: Stream.Stream<GenerationInfo>
  /** Make-before-break: builds and validates the new generation, then swaps. The old one closes once drained. */
  readonly reload: (plugins: ReadonlyArray<Plugin>) => Effect.Effect<GenerationInfo, GenerationRejected>
  readonly pin: Effect.Effect<Pin>
}

export class Kernel extends Context.Service<Kernel, KernelShape>()('maocode/Kernel') {}

export const invoke = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, options?: InvokeOptions): Effect.Effect<O, E | InvokeError, Kernel> =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(operation, input, options))
