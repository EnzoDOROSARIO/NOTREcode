import { defineOperation } from '@maocode/kernel'
import { usageRecord, usageReport, UsageStoreError } from '@maocode/runtime-contracts/usage'
import { Schema } from 'effect'

/**
 * The usage contract lives in `@maocode/runtime-contracts/usage` (plans/work/adapters.md §5 D): a hosted profile records
 * usage with a recorder contribution and no observability plugin, so the producers' contract cannot sit in the plugin
 * that also ships its default recorder. Re-exported here so every import that predates the move keeps compiling, and
 * arriving by either path yields the same operation objects, not copies.
 */
export {
  UsageEntry,
  UsageGroup,
  UsageGroupBy,
  UsageQuery,
  UsageRecordInput,
  usageRecord,
  UsageReport,
  usageReport,
  UsageStoreError,
} from '@maocode/runtime-contracts/usage'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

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

/** What one thread cost so far: the figures a thread's meter line, `mao usage thread` and an agent read alike. */
export const ThreadUsage = Schema.Struct({
  /** Agent turns run in the thread (`runs.list`); `null` when no runs plugin answered. */
  turns: Schema.NullOr(Count),
  /** Model calls recorded for the thread. */
  steps: Count,
  /** Input and output tokens together. */
  tokens: Count,
  /** The share of input tokens read from the provider's cache, in whole percent; `null` before any input token. */
  cacheHit: Schema.NullOr(Count),
  costMicros: Count,
})
export type ThreadUsage = typeof ThreadUsage.Type

export const usageThread = defineOperation({
  id: 'usage.thread',
  kind: 'query',
  description:
    'What one thread consumed so far: agent turns, model calls (steps), tokens, the cache hit rate and the cost. The figures the thread meter line shows. Read-only.',
  input: Schema.Struct({ threadId: Schema.String.annotate({ description: 'Thread id, as `mao threads list` prints it.' }) }),
  output: ThreadUsage,
  error: UsageStoreError,
})

/** One account, model and reasoning effort a thread ran on, over the span of its calls: the thread header's route list. */
export const ThreadRoute = Schema.Struct({
  /** The account the calls were billed to; `null` for calls recorded without one (a key, a local model). */
  account: Schema.NullOr(Schema.String),
  provider: Schema.String,
  /** The full model id, `<provider>/<name>`. */
  model: Schema.String,
  /** The reasoning effort the thread asked for then (`threads.model`); `null` when none was sent or the thread history is unknown. */
  effort: Schema.NullOr(Schema.String),
  /** The first and the last call on this route, epoch milliseconds. */
  firstAt: Count,
  lastAt: Count,
  /** Model calls on this route. */
  calls: Count,
  /** Agent turns that ended on this route (`runs.list`); `null` when no runs plugin answered. */
  turns: Schema.NullOr(Count),
})
export type ThreadRoute = typeof ThreadRoute.Type

export const usageThreadRoutes = defineOperation({
  id: 'usage.threadRoutes',
  kind: 'query',
  description:
    'Every account, model and reasoning effort one thread ran on, the one in use now first: each with its first and last call, its model calls and its agent turns. What the thread header lists under its model chip. Read-only.',
  input: Schema.Struct({ threadId: Schema.String.annotate({ description: 'Thread id, as `mao threads list` prints it.' }) }),
  output: Schema.Struct({ routes: Schema.Array(ThreadRoute) }),
  error: UsageStoreError,
})

/** The observability operations a CLI may call, in one list: what `mao ops list` shows for this plugin. */
export const operations = [usageRecord, usageReport, usageThread, usageThreadRoutes, decisionsRecent] as const
