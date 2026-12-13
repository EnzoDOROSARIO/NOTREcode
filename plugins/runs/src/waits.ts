import { Clock, Duration, Effect, Schema } from 'effect'
import type { WaitOutcome } from './contracts.ts'
import type { RunControl } from './run-control.ts'
import type { WaitReason } from './run-schemas.ts'
import { activity, RunScope } from './run-scope.ts'

export interface AwaitOptions {
  /** Names the wait across replays; defaults to its position among the body's waits. */
  readonly key?: string
  /** Why the run waits, shown on every surface while it does (`PendingWait.reason`). */
  readonly reason?: WaitReason
}

const waitKey = (options: AwaitOptions | undefined) =>
  Effect.flatMap(RunScope, scope => (options?.key === undefined ? scope.nextWaitKey : Effect.succeed(`wait:${options.key}`)))

/** The deadline is computed once and journaled, so a replay after a restart waits for the same instant. */
const deadline = (key: string, compute: Effect.Effect<number>) =>
  activity(`${key}:until`, compute, { output: Schema.Number }).pipe(
    // Computing a deadline cannot fail, so it is never timed out or skipped.
    Effect.catchTags({ ActivityTimedOut: Effect.die, SkipRejected: Effect.die }),
  )

/**
 * Sleeps inside a run body without holding a fiber: the run parks in `waiting` with its deadline in the journal and the
 * runs plugin's timer wakes it, in this process or after a restart. `at` is epoch millis; `duration` counts from the
 * first time the body reached this call.
 */
export const awaitTimer = (
  when: { readonly duration: Duration.Input } | { readonly at: number },
  options?: AwaitOptions,
): Effect.Effect<{ readonly firedAt: number }, RunControl, RunScope> =>
  Effect.gen(function* () {
    const scope = yield* RunScope
    const key = yield* waitKey(options)
    const until = yield* deadline(
      key,
      'at' in when ? Effect.succeed(when.at) : Effect.map(Clock.currentTimeMillis, now => now + Duration.toMillis(Duration.fromInputUnsafe(when.duration))),
    )
    const outcome = yield* scope.wait(
      key,
      options?.reason === undefined ? { kind: 'timer', until, event: null } : { kind: 'timer', until, event: null, reason: options.reason },
    )

    return { firedAt: outcome.at }
  })

/**
 * Waits for the named event, delivered by `runs.signal { event }` from any process (a trigger, a webhook, another run).
 * With `timeout`, the wait ends as `TimedOut` once it passes. The outcome is journaled: a replay returns it.
 */
export const awaitEvent = (event: string, options?: AwaitOptions & { readonly timeout?: Duration.Input }): Effect.Effect<WaitOutcome, RunControl, RunScope> =>
  Effect.gen(function* () {
    const scope = yield* RunScope
    const key = yield* waitKey(options)
    const timeout = options?.timeout
    const until =
      timeout === undefined
        ? null
        : yield* deadline(
            key,
            Effect.map(Clock.currentTimeMillis, now => now + Duration.toMillis(Duration.fromInputUnsafe(timeout))),
          )
    return yield* scope.wait(key, options?.reason === undefined ? { kind: 'event', until, event } : { kind: 'event', until, event, reason: options.reason })
  })
