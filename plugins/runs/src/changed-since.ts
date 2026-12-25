import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { RunError } from './contracts.ts'

/** The runs of a thread that changed after a place in their order, for a reader that keeps what it read. Kept out of `contracts.ts` for the reason `handover.ts` gives. */
export const runsChangedSince = defineOperation({
  id: 'runs.changedSince',
  kind: 'query',
  description:
    'Internal: the runs of one thread that changed after a place, the longest unchanged first, a page at a time. The place is the last row a reader kept: its `updatedAt` and `runId`. Read by plugins that keep what they read of a run, such as the times of `usage.threadTiming`. Read-only.',
  input: Schema.Struct({
    threadId: Schema.String,
    after: Schema.Struct({ updatedAt: Schema.Number, runId: Schema.String }),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  }),
  output: Schema.Array(Schema.Struct({ runId: Schema.String, kind: Schema.String, ended: Schema.Boolean, createdAt: Schema.Number, updatedAt: Schema.Number })),
  error: RunError,
})
