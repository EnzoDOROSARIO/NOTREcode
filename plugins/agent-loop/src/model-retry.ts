import { ModelError, providerOf } from '@notrecode/models/contracts'
import type { WaitReason } from '@notrecode/runs/contracts'
import { Duration, Effect, Schema } from 'effect'

/**
 * A model step that failed in a way time can fix (owner round 52, after Claude Code, Codex and t3code): a rate limit, an
 * overload, a provider or network error, or a quota that names when it resets. It is committed as the step's result, so
 * a run resumed from its journal knows how many attempts already failed and never calls the model again for them.
 */
export const LimitedStep = Schema.TaggedStruct('Limited', {
  model: Schema.String,
  provider: Schema.String,
  reason: Schema.String,
  message: Schema.String,
  hint: Schema.String,
  retryAfterMillis: Schema.NullOr(Schema.Number),
})
export type LimitedStep = typeof LimitedStep.Type

/** `agent-loop.modelRetry` with its defaults filled. */
export interface ModelRetrySettings {
  readonly maxAttempts: number
  readonly maxWaitMillis: number
  readonly baseDelayMillis: number
  /** One attempt's wall-clock ceiling, pre-call waits included; `0` leaves it unbounded. */
  readonly stepTimeoutMillis: number
}

export const modelRetryDefaults: ModelRetrySettings = { maxAttempts: 8, maxWaitMillis: 10 * 60_000, baseDelayMillis: 5_000, stepTimeoutMillis: 60 * 60_000 }

/** Reasons a wait can fix on its own: the models plugin's retryable ones. */
const transient: ReadonlySet<string> = new Set(['rate-limited', 'overloaded', 'server', 'network', 'stalled'])

const labels = new Map([
  ['rate-limited', 'Rate limited'],
  ['overloaded', 'Provider overloaded'],
  ['server', 'Provider error'],
  ['network', 'Network error'],
  ['stalled', 'Provider stalled'],
  ['quota', 'Quota exhausted'],
])

/** Whether the step waits instead of failing: a transient failure, or a quota whose reset the provider named. */
const waitable = (error: ModelError): boolean => transient.has(error.reason) || (error.reason === 'quota' && error.retryAfterMillis !== undefined)

/** The failure as the step's committed result, or `undefined` when no wait fixes it and the run fails as before. */
const limitedOf = (error: ModelError): LimitedStep | undefined =>
  waitable(error)
    ? {
        _tag: 'Limited',
        model: error.model,
        provider: error.provider,
        reason: error.reason,
        message: error.message,
        hint: error.hint,
        retryAfterMillis: error.retryAfterMillis ?? null,
      }
    : undefined

/**
 * What the run does after attempt `attempt` failed: wait `waitMillis` and try again, or park until someone resumes it.
 * The deadline itself is computed and journaled by the wait (`awaitEvent`), so a replay waits for the same instant.
 */
type RetryPlan = { readonly _tag: 'Wait'; readonly waitMillis: number; readonly reason: WaitReason } | { readonly _tag: 'Park'; readonly reason: WaitReason }

/**
 * The provider's `retry-after` when it gave one, else exponential backoff capped at `maxWaitMillis`. A quota with a
 * known reset waits for it however far it is; a rate limit asking for longer than `maxWaitMillis`, or the last of
 * `maxAttempts`, parks the run as resumable: Retry now (`retryNow`) or `runs.signal` wakes it, Stop cancels it.
 */
const plan = (input: {
  readonly limited: LimitedStep
  readonly attempt: number
  readonly settings: ModelRetrySettings
  readonly retryNow: string
}): RetryPlan => {
  const { limited, attempt, settings } = input
  const label = labels.get(limited.reason) ?? 'Model unavailable'
  const asked = limited.retryAfterMillis
  const quota = limited.reason === 'quota'
  const backoff = Math.min(settings.baseDelayMillis * 2 ** (attempt - 1), settings.maxWaitMillis)
  const wait = asked ?? backoff
  const reason = (hint: string | null): WaitReason => ({
    label,
    detail: limited.message,
    hint,
    attempt,
    attempts: settings.maxAttempts,
    retryNow: input.retryNow,
  })
  if (quota && asked !== null) return { _tag: 'Wait', waitMillis: asked, reason: reason(limited.hint) }
  if (attempt >= settings.maxAttempts || wait > settings.maxWaitMillis) return { _tag: 'Park', reason: reason(limited.hint) }
  return { _tag: 'Wait', waitMillis: wait, reason: reason(null) }
}

/**
 * Ends an attempt that outlives `stepTimeoutMillis` as `stalled`, so the plan above retries it like a provider stall. The
 * provider's stall bounds time only its stream: a wait in front of it (account pick, admission, a `models.invoke`
 * wrapper) or in the step around it had no bound, and a step could sit `running` for hours with no call made.
 */
const withinCeiling =
  (input: { readonly model: string; readonly settings: ModelRetrySettings }) =>
  <A, E, R>(attempt: Effect.Effect<A, E, R>): Effect.Effect<A, E | ModelError, R> => {
    const millis = input.settings.stepTimeoutMillis
    if (millis === 0) return attempt
    return Effect.timeoutOrElse(attempt, {
      duration: Duration.millis(millis),
      orElse: () =>
        Effect.fail(
          new ModelError({
            model: input.model,
            provider: providerOf(input.model),
            reason: 'stalled',
            message: `${input.model} gave no answer within ${millis / 1000}s (the step's ceiling, waits before the call included)`,
            hint: 'The step is retried; raise agent-loop.modelRetry.stepTimeoutSeconds if a step legitimately runs longer.',
          }),
        ),
    })
  }

/** The event that ends a retry wait at once: Retry now on any surface sends it with `runs.signal`. */
const retryNowEvent = (runId: string) => `agent.retry-now:${runId}`

export class ModelRetry {
  static readonly limitedOf = limitedOf
  static readonly plan = plan
  static readonly retryNowEvent = retryNowEvent
  static readonly withinCeiling = withinCeiling
}
