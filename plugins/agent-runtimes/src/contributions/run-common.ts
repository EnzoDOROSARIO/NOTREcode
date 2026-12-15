import { AgentLoopFailure } from '@notrecode/agent-loop/contracts'

/** The run states in which a turn still holds its thread: a second caller joins it instead of spawning a CLI. */
export const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const

/** The errors a runs operation answers with; each becomes one refusal that names the run and the next step. */
export const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

export const runsFailure = (error: { readonly _tag: string }) =>
  new AgentLoopFailure({ message: `runs failed: ${error._tag}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })
