import { Schema } from 'effect'

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

/**
 * `plugins.builtin.self-improve.config`. Its own module, importing `effect` only, so the runtime's built-in table can
 * hold it without evaluating the plugin. Every collector is on and free (one SQLite row per friction event, nothing on
 * a successful fast call beyond a clock read); the model review is the one part that spends money, so it is off until
 * `review.enabled` is set.
 */
export const SelfImproveOptions = Schema.Struct({
  collectors: Schema.optionalKey(
    Schema.Struct({
      /** Failed mutation calls (and queries with `queries`), keyed by operation and error tag. Default on. */
      failures: Schema.optionalKey(Schema.Boolean),
      /** Mutation calls (and queries with `queries`) slower than `slowMs`. Default on. */
      slow: Schema.optionalKey(Schema.Boolean),
      /**
       * Time and record queries too. Default off: a failing query is mostly a probe (`workspaces.get` asking whether a
       * thread has a workspace, the top signal of the first dogfooding pass), and unwrapped queries keep the kernel's
       * direct path for reads, the hot path.
       */
      queries: Schema.optionalKey(Schema.Boolean),
      /** Rejected approvals (`runs.reject`) and retried runs (`runs.retry`). Default on. */
      runs: Schema.optionalKey(Schema.Boolean),
      /** A human message right after an agent's that reads as pushback (lexical, first 400 characters). Default on. */
      corrections: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /**
   * Error tags that are control flow, not friction. Default `['RunSuspended']` (a durable run parking on an approval).
   */
  ignoreErrors: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Default 30 000 ms. */
  slowMs: Schema.optionalKey(PositiveInt),
  /** Events kept; the oldest are dropped beyond it. Default 5 000. */
  maxEvents: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 1_000_000 }))),
  /**
   * When a signal counts as recurring: seen in `threads` threads or `hits` times. Defaults 2 and 3, so one person's
   * session proposes once the same failure comes back (3 and 10 proposed nothing in the first dogfooding pass).
   */
  recurring: Schema.optionalKey(Schema.Struct({ threads: Schema.optionalKey(PositiveInt), hits: Schema.optionalKey(PositiveInt) })),
  review: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.Boolean,
      /** A cheap model; default `deepseek/deepseek-chat`. `models.invoke` checks the id. */
      model: Schema.optionalKey(Schema.NonEmptyString),
      maxOutputTokens: Schema.optionalKey(PositiveInt),
      /** Signals sent to the model per review. Default 10. */
      maxSignals: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    }),
  ),
})
export type SelfImproveOptions = typeof SelfImproveOptions.Type

export const defaultThresholds = { threads: 2, hits: 3 } as const
