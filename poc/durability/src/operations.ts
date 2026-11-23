import { defineOperation, PlanDrift } from '@maocode/kernel'
import { Schema } from 'effect'
import { JournalError, StaleEpoch } from './journal.ts'
import { runMachine, RunState } from './run-machine.ts'

export const ModelStep = Schema.Struct({ key: Schema.String, line: Schema.String })

export const modelsInvoke = defineOperation({
  id: 'models.invoke',
  kind: 'query',
  description: 'Stubbed model call: plans the lines to append, then summarizes.',
  input: Schema.Struct({ prompt: Schema.String, phase: Schema.Literals(['plan', 'summary']) }),
  output: Schema.Struct({ text: Schema.String, steps: Schema.Array(ModelStep) }),
})

export const ToolResult = Schema.Struct({ idempotencyKey: Schema.String, outcome: Schema.Literals(['appended', 'reconciled']) })

export const toolsExecute = defineOperation({
  id: 'tools.execute',
  kind: 'mutation',
  description: 'Appends one line to a file. Runs only when the user asked.',
  input: Schema.Struct({ path: Schema.String, line: Schema.String, idempotencyKey: Schema.String, approvedBy: Schema.NullOr(Schema.String) }),
  output: ToolResult,
  matchKey: () => 'append-line',
})

export class RunNotFound extends Schema.TaggedError<RunNotFound>()('RunNotFound', { runId: Schema.String }) {}

const RunError = Schema.Union([RunNotFound, PlanDrift, JournalError, StaleEpoch])

export const RunOutcome = Schema.Struct({
  runId: Schema.String,
  state: RunState,
  output: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(Schema.String),
})
export type RunOutcome = typeof RunOutcome.Type

export const RunInput = Schema.Struct({ prompt: Schema.String, path: Schema.String })

export const runsStart = defineOperation({
  id: 'runs.start',
  kind: 'mutation',
  description: 'Starts a durable agent run, or drives an existing one with the same id. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, ...RunInput.fields }),
  output: RunOutcome,
  error: RunError,
})

export const runsResume = defineOperation({
  id: 'runs.resume',
  kind: 'mutation',
  description:
    'Resumes a run from its journal on the plugins it was pinned to. On PlanDrift, reinstall the `removed` plugin versions, or resume with `acceptDrift: true` to re-pin the run on the current plugins.',
  input: Schema.Struct({ runId: Schema.String, acceptDrift: Schema.Boolean }),
  output: RunOutcome,
  error: RunError,
})

/** The run engine itself is pinned: its version names the lifecycle machine, so a machine change is drift too. */
export const runsDrive = defineOperation({
  id: 'runs.drive',
  kind: 'mutation',
  version: `${runMachine.id}@${runMachine.version ?? 'unversioned'}`,
  description: 'Drives a run on the plugins it is pinned to; runs.start and runs.resume call it with the run pin. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String }),
  output: RunOutcome,
  error: RunError,
})

export const runsSignal = defineOperation({
  id: 'runs.signal',
  kind: 'mutation',
  description: 'Delivers approve, reject or cancel to a run. Deduplicated by signalId; takes effect at the next activity boundary.',
  input: Schema.Struct({
    runId: Schema.String,
    signalId: Schema.String,
    kind: Schema.Literals(['approve', 'reject', 'cancel']),
    by: Schema.String,
    reason: Schema.String,
  }),
  output: Schema.Struct({ recorded: Schema.Boolean }),
  error: RunError,
})
