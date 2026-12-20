import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { RunError } from './contracts.ts'

// Server-side storage operations stay out of `contracts.ts`, which the browser client bundles whole: their Schemas would ship to every page.
const ArchivedSteps = Schema.Struct({
  /** Settled runs whose step results moved (or would move) to segments. */
  runs: Schema.Int,
  steps: Schema.Int,
  /** The step results' bytes as stored in the journal. */
  bytes: Schema.Int,
  /** The zstd segments written, one per run, and their bytes; zero for a dry run. */
  segmentBytes: Schema.Int,
})

export const runsArchiveSteps = defineOperation({
  id: 'runs.archiveSteps',
  kind: 'mutation',
  exposure: ['default'],
  description:
    'Moves the step results of settled runs of `kind` (default `agent.turn`) last updated more than `olderThanDays` (default 7) ago to verified zstd segments under `archive/steps` beside the database, one per run. The run, its events and its records stay; a fork, replay or inspect of such a run restores its results first. Without `apply: true` it only counts what would move. An in-memory journal moves nothing. With the installation default it moves results only behind a verified backup younger than a day.',
  input: Schema.Struct({
    olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    kind: Schema.optionalKey(Schema.String.annotate({ description: 'The run kind whose step results move; omitted, `agent.turn`.' })),
    apply: Schema.optionalKey(
      Schema.Boolean.annotate({ description: 'Write the segments and drop the moved results; without it, only count what would move.' }),
    ),
  }),
  output: ArchivedSteps,
  error: RunError,
})
