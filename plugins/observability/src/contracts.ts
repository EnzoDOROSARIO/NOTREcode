import { defineOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const UsageRecordInput = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  /** Defaults to the calling participant. */
  participant: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls made by this participant id.' })),
  /** Defaults to the caller's thread scope, when it has one. */
  thread: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls made in this thread (`mao threads list`).' })),
  /**
   * The configured account that paid, as `models.account` answered it; omitted groups under `null` (a provider billed
   * directly, or a recorder that never knew).
   */
  account: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls this account paid for (`mao accounts list`).' })),
  /**
   * The project the work belongs to; omitted reads the caller's project scope, then the thread's own project. A thread
   * started without one groups under `null`.
   */
  project: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls made from this project path.' })),
  /** The whole prompt, cache reads and cache writes included: a hit rate is `cachedTokens` over this. */
  inputTokens: Count,
  outputTokens: Count,
  /** The part of `inputTokens` the provider served from its prompt cache. */
  cachedTokens: Count,
  /**
   * The part of `inputTokens` the provider wrote into its prompt cache on this call. Optional and 0 when omitted: a
   * provider without a prompt cache (or a recorder that never reported one) writes nothing, and every caller that
   * predates the field meant exactly that.
   */
  cacheWriteTokens: Schema.optionalKey(Count),
  costMicros: Count,
  /** False when tokens or cost were estimated instead of reported by the provider. */
  measured: Schema.Boolean,
})
export type UsageRecordInput = typeof UsageRecordInput.Type

export const UsageEntry = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  participant: Schema.String,
  thread: Schema.optionalKey(Schema.String),
  /** The configured account that paid, or `null` when the provider billed directly. */
  account: Schema.NullOr(Schema.String),
  /** The project the call belongs to, or `null` for a thread started without one. */
  project: Schema.NullOr(Schema.String),
  inputTokens: Count,
  outputTokens: Count,
  cachedTokens: Count,
  cacheWriteTokens: Count,
  costMicros: Count,
  measured: Schema.Boolean,
  /** Epoch milliseconds, from the Effect `Clock`. */
  at: Count,
})
export type UsageEntry = typeof UsageEntry.Type

export const UsageGroupBy = Schema.Literals(['participant', 'thread', 'model', 'provider', 'account', 'project'])
export type UsageGroupBy = typeof UsageGroupBy.Type

export const UsageQuery = Schema.Struct({
  groupBy: UsageGroupBy.annotate({ description: 'What one row totals: participant, thread, model, provider, account or project.' }),
  /** Inclusive lower bound, epoch milliseconds. */
  from: Schema.optionalKey(Count),
  /** Exclusive upper bound, epoch milliseconds. */
  to: Schema.optionalKey(Count),
  participant: Schema.optionalKey(Schema.String),
  thread: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls to this model, as provider/model.' })),
  provider: Schema.optionalKey(Schema.String.annotate({ description: 'Only calls served by this provider.' })),
  account: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
})
export type UsageQuery = typeof UsageQuery.Type

export const UsageGroup = Schema.Struct({
  /** The participant, thread, model, provider, account or project; `null` groups entries recorded without one. */
  key: Schema.NullOr(Schema.String),
  calls: Count,
  inputTokens: Count,
  outputTokens: Count,
  cachedTokens: Count,
  /** The part of `inputTokens` written into the cache: what a later call in the same cache lifetime can read. */
  cacheWriteTokens: Count,
  costMicros: Count,
  /** Calls whose numbers were estimated; their share of the totals is approximate. */
  estimatedCalls: Count,
})
export type UsageGroup = typeof UsageGroup.Type

export const UsageReport = Schema.Struct({ groups: Schema.Array(UsageGroup) })
export type UsageReport = typeof UsageReport.Type

export class UsageStoreError extends Schema.TaggedError<UsageStoreError>()('UsageStoreError', {
  reason: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Check that the SQLite database under MAOCODE_HOME is writable and not locked by another process, then retry.'),
    ),
  ),
}) {}

export const usageRecord = defineOperation({
  id: 'usage.record',
  kind: 'mutation',
  description: 'Record the tokens and cost one model call consumed. Runs only when a model call finished or the user asked to record usage.',
  input: UsageRecordInput,
  output: UsageEntry,
  error: UsageStoreError,
})

export const usageReport = defineOperation({
  id: 'usage.report',
  kind: 'query',
  description:
    'Tokens and cost consumed, grouped by participant, thread, model, provider, account or project, over an optional time range and with optional filters.',
  input: UsageQuery,
  output: UsageReport,
  error: UsageStoreError,
})

const VerdictSchema = Schema.Union([
  Schema.TaggedStruct('Allow', {}),
  Schema.TaggedStruct('Defer', {}),
  Schema.TaggedStruct('Ask', { reason: Schema.String }),
  Schema.TaggedStruct('Deny', { reason: Schema.String }),
])

export const DecisionEntry = Schema.Struct({
  /** Monotonic within one ring; tells whether entries were dropped between two reads. */
  sequence: Count,
  at: Count,
  operationId: Schema.String,
  contribution: Schema.String,
  verdict: VerdictSchema,
  correlationId: Schema.String,
  /** Set on an `Allow` that admitted an `Ask` because of an approval: the approver, or `envelope:<id>` for an approval envelope. */
  approvedBy: Schema.optionalKey(Schema.String),
})
export type DecisionEntry = typeof DecisionEntry.Type

export const decisionsRecent = defineOperation({
  id: 'decisions.recent',
  kind: 'query',
  description:
    'The most recent guard verdicts (deny, ask, defer, and asks admitted by an approval with `approvedBy`), newest last, with the contribution that gave them.',
  input: Schema.Struct({ limit: Schema.optionalKey(Count) }),
  output: Schema.Struct({ entries: Schema.Array(DecisionEntry) }),
})
