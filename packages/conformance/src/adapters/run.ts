import { Cause, Effect, Exit, Schema, type Scope } from 'effect'

/**
 * One scenario every implementation runs on a fresh instance. `run` fails (or dies) when the implementation breaks the
 * contract outright; otherwise it returns an observation, and every implementation must observe the same value.
 */
export interface AdapterCase<S> {
  readonly name: string
  readonly run: (subject: S) => Effect.Effect<Schema.Json, unknown, Scope.Scope>
}

/** An implementation under test: `make` builds a fresh instance in the case's scope. */
export interface AdapterImplementation<S, R> {
  readonly name: string
  readonly make: Effect.Effect<S, unknown, R | Scope.Scope>
}

export const CaseOutcome = Schema.Struct({
  implementation: Schema.String,
  ok: Schema.Boolean,
  observation: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.String),
})
export type CaseOutcome = typeof CaseOutcome.Type

export const AdapterReport = Schema.Struct({
  suite: Schema.String,
  implementations: Schema.Array(Schema.String),
  cases: Schema.Array(
    Schema.Struct({
      case: Schema.String,
      outcomes: Schema.Array(CaseOutcome),
      /** Every implementation succeeded and observed the same value. */
      agree: Schema.Boolean,
    }),
  ),
})
export type AdapterReport = typeof AdapterReport.Type

const messageOf = (cause: Cause.Cause<unknown>) => {
  const squashed = Cause.squash(cause)
  return squashed instanceof Error
    ? squashed.message
    : typeof squashed === 'object' && squashed !== null && 'message' in squashed
      ? String(squashed.message)
      : String(squashed)
}

/** Runs every case on every implementation; never fails, the report says which case diverged where. */
export const runAdapterSuite = <S, R>(options: {
  readonly suite: string
  readonly cases: ReadonlyArray<AdapterCase<S>>
  readonly implementations: ReadonlyArray<AdapterImplementation<S, R>>
}): Effect.Effect<AdapterReport, never, R> =>
  Effect.gen(function* () {
    const cases = yield* Effect.forEach(options.cases, adapterCase =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(options.implementations, implementation =>
          Effect.map(Effect.exit(Effect.scoped(Effect.flatMap(implementation.make, subject => adapterCase.run(subject)))), (exit): CaseOutcome =>
            Exit.isSuccess(exit)
              ? { implementation: implementation.name, ok: true, observation: exit.value }
              : { implementation: implementation.name, ok: false, error: messageOf(exit.cause).slice(0, 400) },
          ),
        )
        const observed = new Set(outcomes.map(outcome => JSON.stringify(outcome.observation)))
        return { case: adapterCase.name, outcomes, agree: outcomes.every(outcome => outcome.ok) && observed.size === 1 }
      }),
    )
    return { suite: options.suite, implementations: options.implementations.map(implementation => implementation.name), cases }
  })

/** Lines naming each case that failed or diverged, per implementation: empty when the suite passed. */
export const adapterFailures = (report: AdapterReport): ReadonlyArray<string> =>
  report.cases.flatMap(each =>
    each.agree
      ? []
      : [
          `${report.suite} / ${each.case}: ${each.outcomes
            .map(outcome => `${outcome.implementation} ${outcome.ok ? `observed ${JSON.stringify(outcome.observation)}` : `failed: ${outcome.error ?? ''}`}`)
            .join('; ')}`,
        ],
  )
