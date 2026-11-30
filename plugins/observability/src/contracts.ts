import { defineOperation } from '@maocode/kernel'
import { usageRecord, usageReport } from '@maocode/runtime-contracts/usage'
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

/** The observability operations a CLI may call, in one list: what `mao ops list` shows for this plugin. */
export const operations = [usageRecord, usageReport, decisionsRecent] as const
