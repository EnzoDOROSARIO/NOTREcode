import type { KernelShape, WireError } from '@maocode/kernel'
import { Cause, Effect, Exit, Option, Ref } from 'effect'
import type { CliFailure } from '../errors.ts'
import type { CliEnvironment, CliRequirements, CliRuntimeOptions } from '../runtime.ts'
import type { ExposedOperation } from './manifest.ts'

/**
 * The built-in entries a one-shot call boots, or `None` for every enabled one: what the current manifest recorded for a
 * query (`builtins`). Only a query narrows (a rerun is safe when it reached an entry left out), and only in a bundle:
 * from sources a plugin's own edit does not change the manifest key, so the recorded plan could be stale.
 */
export const narrowedBuiltins = (options: { readonly exposed: ExposedOperation; readonly bundled: boolean }) =>
  options.exposed.kind === 'query' && options.bundled ? Option.fromNullishOr(options.exposed.builtins) : Option.none()

/** The call reached an operation whose entry, or whose keyed implementation's entry, the narrowed boot left out. */
const reachedLeftOut = (error: WireError) => error._tag === 'ResolutionError' && (error.kind === 'UnknownOperation' || error.kind === 'MissingImpl')

/**
 * Runs `use` on a runtime that boots only `only` (and what it requires). When the call reaches an entry left out, or
 * the narrowed generation does not boot, the command runs once more on the full runtime: only queries narrow, so the
 * rerun repeats no effect. A failure the call met on its own (a missing thread, a refused guard) stays a failure.
 */
export const withNarrowedRuntime = <A>(options: {
  readonly only: ReadonlyArray<string>
  readonly runtime: CliRuntimeOptions
  readonly use: (kernel: KernelShape) => Effect.Effect<A, CliFailure, CliEnvironment>
}): Effect.Effect<A, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    const { withCliRuntime } = yield* Effect.promise(() => import('../runtime.ts'))
    const entered = yield* Ref.make(false)
    const missed = yield* Ref.make(false)
    const watched = (kernel: KernelShape): KernelShape => ({
      ...kernel,
      invokeEncoded: (operationId, input, invokeOptions) =>
        kernel.invokeEncoded(operationId, input, invokeOptions).pipe(Effect.tapError(error => (reachedLeftOut(error) ? Ref.set(missed, true) : Effect.void))),
    })
    const narrowed = yield* Effect.exit(
      withCliRuntime(({ kernel }) => Effect.andThen(Ref.set(entered, true), options.use(watched(kernel))), { ...options.runtime, onlyBuiltins: options.only }),
    )
    if (Exit.isSuccess(narrowed)) return narrowed.value
    const rerun = !Cause.hasInterruptsOnly(narrowed.cause) && ((yield* Ref.get(missed)) || !(yield* Ref.get(entered)))
    if (!rerun) return yield* Effect.failCause(narrowed.cause)
    yield* Effect.logDebug('the narrowed boot did not serve this query; running it on every built-in', narrowed.cause)
    return yield* withCliRuntime(({ kernel }) => options.use(kernel), options.runtime)
  }).pipe(Effect.withSpan('cli query narrowed', { attributes: { builtins: options.only.length } }))
