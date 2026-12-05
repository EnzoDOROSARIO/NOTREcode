import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A range, never a point: an estimate that names one number claims a precision it does not have. */
export const QuoteRange = Schema.Struct({ low: Schema.Number, high: Schema.Number })
export type QuoteRange = typeof QuoteRange.Type

export const Quote = Schema.Struct({
  /** The model the turn would call, `<provider>/<name>`; `null` when neither the input nor the thread named one. */
  model: Schema.NullOr(Schema.String),
  /** The account that would pay, as `models.account` answered it; `null` for none. */
  account: Schema.NullOr(Schema.String),
  /** How many runs the price covers: a Best-of ×N or a workflow fan-out multiplies it. */
  fanout: Count,
  /** Input and output tokens over every call of the turn, times `fanout`. */
  tokens: QuoteRange,
  /** Micro-dollars; `null` when the model has no known price (the chip shows `?`). */
  costMicros: Schema.NullOr(QuoteRange),
  /**
   * The share of the account's current window, calibrated on what the window already took (`share: null` when it cannot
   * be), and where the window ends at this pace with this turn in it (`projectedPercent`).
   */
  quota: Schema.NullOr(
    Schema.Struct({
      account: Schema.String,
      window: Schema.String,
      usedPercent: Schema.Number,
      share: Schema.NullOr(QuoteRange),
      projectedPercent: Count,
    }),
  ),
  /** Every budget the thread counts against that the quote can measure, with its percent once the turn ran at the high end. */
  budgets: Schema.Array(Schema.Struct({ id: Schema.String, percentAfter: Count })),
  /** Why Send should ask once (the window would end past 100 % at this pace, or a budget pass its 80 % mark); `null` when it need not. */
  warn: Schema.NullOr(Schema.String),
  /** What the estimate is made of, so a reader can check it. `assumed`: no turn was recorded yet, so defaults stood in. */
  basis: Schema.Struct({
    promptTokens: Count,
    calls: QuoteRange,
    outputPerCall: QuoteRange,
    assumed: Schema.Boolean,
    /**
     * The provider cache the next call finds, from the age of the thread's last call to this model against the lifetime
     * the provider documents: `warm` within it, `cold` past the longest one, `unknown` between (priced both ways).
     */
    cache: Schema.Literals(['warm', 'cold', 'unknown']),
    /** The prompt's images in tokens, by each provider's formula from their stored pixel size; bounds for an unread size. */
    imageTokens: QuoteRange,
    /** True when the prompt passes the compaction threshold, so the turn pays a summary first and starts cold. */
    compacts: Schema.Boolean,
  }),
})
export type Quote = typeof Quote.Type

export const usageQuote = defineOperation({
  id: 'usage.quote',
  kind: 'query',
  description:
    "Estimate what the next agent turn on a thread would cost before it runs: tokens from the thread's context now (plus `draftChars` not sent yet), an output range from the thread's recorded calls, the model's price, the share of the paying account's current quota window and the budgets it counts against, as ranges. `fanout` multiplies it for a Best-of or a workflow. Spends no tokens and starts no process. Read-only.",
  input: Schema.Struct({
    thread: Schema.String.annotate({ description: 'Thread id, as `mao threads list` prints it.' }),
    model: Schema.optionalKey(Schema.String.annotate({ description: 'The model to price, `<provider>/<name>`; default: the one the thread runs.' })),
    account: Schema.optionalKey(
      Schema.String.annotate({ description: 'The account to measure against (`mao accounts list`); default: the one that would pay.' }),
    ),
    fanout: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })).annotate({ description: 'Runs launched at once (Best-of ×N). Default 1.' }),
    ),
    draftChars: Schema.optionalKey(Count.annotate({ description: 'Characters typed and not sent yet. Default 0.' })),
  }),
  output: Quote,
})
