import { Context, Effect, type Stream } from 'effect'
import type { GenerationRejected, InvokeError, ResolutionError, WireError } from './errors.ts'
import type { PlanExplanation } from './explain.ts'
import type { Invocation } from './invocation.ts'
import type { AnyOperation, OperationDef, StreamKind, UnaryKind } from './operation.ts'
import type { Plugin } from './plugin.ts'

/**
 * Names the behavior a durable run started with. `identity` is a content address of the loaded plugins and
 * operation versions, so it survives restarts: the same plugins give the same identity in any process.
 */
export interface PinRef {
  readonly identity: string
  /** `id@version` of every plugin, so a drift can say what changed. */
  readonly plugins: ReadonlyArray<string>
}

export interface InvokeOptions {
  /** Run on pinned behavior. Guards still come from the current generation. Nested calls inherit the pin. */
  readonly pin?: PinRef
}

export interface GenerationInfo {
  readonly id: number
  readonly identity: string
  readonly plugins: ReadonlyArray<{ readonly id: string; readonly version: string }>
  /** Plugin ids added, removed or changed (version) relative to the previous generation. */
  readonly changes: { readonly added: ReadonlyArray<string>; readonly removed: ReadonlyArray<string>; readonly changed: ReadonlyArray<string> }
  readonly diagnostics: ReadonlyArray<string>
}

export interface ReloadOptions {
  /** Reject the whole generation when any plugin's setup fails, instead of committing without it. */
  readonly strict?: boolean
}

export interface Pin extends PinRef {
  readonly generation: number
  /** Lets the pinned generation close once nothing else uses it. The identity stays valid for resuming later. */
  readonly release: Effect.Effect<void>
}

export interface KernelShape {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: NoInfer<I>, options?: InvokeOptions) => Effect.Effect<O, E | InvokeError>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: NoInfer<I>, options?: InvokeOptions) => Stream.Stream<O, E | InvokeError>
  /** For transports (CLI, HTTP, MCP, peers): find by id, decode input, call by kind, encode output and errors. */
  readonly invokeEncoded: (operationId: string, input: unknown, options?: InvokeOptions) => Effect.Effect<unknown, WireError>
  readonly streamEncoded: (operationId: string, input: unknown, options?: InvokeOptions) => Stream.Stream<unknown, WireError>
  /** `input` resolves match keys, so the explanation matches what that input would run. */
  readonly explain: (operation: AnyOperation, invocation?: Invocation, input?: unknown) => Effect.Effect<PlanExplanation, ResolutionError>
  readonly operations: Effect.Effect<ReadonlyArray<AnyOperation>>
  readonly operation: (operationId: string) => Effect.Effect<AnyOperation, ResolutionError>
  readonly generation: Effect.Effect<GenerationInfo>
  readonly generations: Stream.Stream<GenerationInfo>
  /**
   * Make-before-break: builds and validates the new generation, then swaps. The old one closes once drained.
   * Plugin setups get the services the kernel was created with; a plugin needing anything else fails its setup and
   * is excluded with a diagnostic.
   */
  readonly reload: (plugins: ReadonlyArray<Plugin<unknown>>, options?: ReloadOptions) => Effect.Effect<GenerationInfo, GenerationRejected>
  readonly pin: Effect.Effect<Pin>
}

export class Kernel extends Context.Service<Kernel, KernelShape>()('maocode/Kernel') {}

export const invoke = <I, O, E>(
  operation: OperationDef<I, O, E, UnaryKind>,
  input: NoInfer<I>,
  options?: InvokeOptions,
): Effect.Effect<O, E | InvokeError, Kernel> => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(operation, input, options))
