import { AgentLoopFailure } from '../contracts.ts'

/** A run is active while it holds its thread: those states keep a new turn joining it instead of starting. */
export const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const

export const runsFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new AgentLoopFailure({ message: `${error._tag}: ${error.message}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

export const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

/** A dependency's typed failure, as an `AgentLoopFailure` whose hint names the plugin to check. */
export const dependencyFailure =
  (what: string) =>
  (error: { readonly _tag: string; readonly message: string }): AgentLoopFailure =>
    new AgentLoopFailure({ message: `${what} failed: ${error._tag}: ${error.message}`, hint: `Check the plugin that provides ${what}, then retry.` })
