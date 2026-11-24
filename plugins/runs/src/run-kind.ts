import { contribute, type Contribution, type Kernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { RunBodyFailed, runsBody, runsKinds } from './contracts.ts'
import { describe, isRunControl } from './run-control.ts'
import { CurrentRunScope, RunScope } from './run-scope.ts'

/**
 * Registers a run kind: `runs.start { kind }` runs `run` as a durable body. Put the result in a plugin's setup. The body
 * may use `activity`, `awaitApproval`, `awaitTimer`, `awaitEvent` and `runChild`; any other failure fails the run with its message, and `runs.retry` replays it.
 */
export const runKind = <I, O, E>(definition: {
  readonly kind: string
  readonly description: string
  readonly input: Schema.Codec<I, unknown>
  readonly output: Schema.Codec<O, unknown>
  /**
   * The states that start the saga on their own when a committed activity declared `compensate` (default both).
   * `['cancelled']` keeps a failed run retryable; `[]` leaves every saga to an explicit `runs.compensate`.
   */
  readonly compensateOn?: ReadonlyArray<'failed' | 'cancelled'>
  readonly run: (input: I) => Effect.Effect<O, E, RunScope | Kernel>
}): ReadonlyArray<Contribution> => {
  const decodeInput = Schema.decodeUnknownEffect(Schema.toCodecJson(definition.input))
  const encodeOutput = Schema.encodeUnknownEffect(Schema.toCodecJson(definition.output))
  const toJson = Schema.decodeUnknownEffect(Schema.Json)
  return [
    contribute(runsBody).impl({
      name: definition.kind,
      match: { keys: [definition.kind] },
      run: body =>
        Effect.gen(function* () {
          const scope = yield* CurrentRunScope
          if (scope === undefined) return yield* Effect.die(`runs.body ${definition.kind} called outside runs.drive`)
          const input = yield* Effect.mapError(
            decodeInput(body.input),
            error => new RunBodyFailed({ message: `invalid input for ${definition.kind}: ${error.message}` }),
          )
          const output = yield* definition.run(input).pipe(
            Effect.provideService(RunScope, scope),
            Effect.mapError(error => (isRunControl(error) ? error : new RunBodyFailed({ message: describe(error) }))),
          )
          return yield* Effect.flatMap(encodeOutput(output), toJson).pipe(
            Effect.mapError(error => new RunBodyFailed({ message: `invalid output of ${definition.kind}: ${error.message}` })),
          )
        }).pipe(Effect.catchDefect(defect => Effect.fail(new RunBodyFailed({ message: `defect: ${describe(defect)}` })))),
    }),
    contribute(runsKinds).finalize({
      name: definition.kind,
      map: kinds =>
        Effect.succeed([
          ...kinds,
          definition.compensateOn === undefined
            ? { kind: definition.kind, description: definition.description }
            : { kind: definition.kind, description: definition.description, compensateOn: [...definition.compensateOn] },
        ]),
    }),
  ]
}
