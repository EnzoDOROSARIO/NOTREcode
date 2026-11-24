import { JournalError, RunSuspended, StaleEpoch } from './contracts.ts'

/** What a run body can fail with besides its own errors: the engine's control flow and journal failures. */
export type RunControl = RunSuspended | JournalError | StaleEpoch

export const isRunControl = (error: unknown): error is RunControl =>
  error instanceof RunSuspended || error instanceof JournalError || error instanceof StaleEpoch

/** Kernel refusals (`OperationDenied`, `ApprovalRequired`) carry their text in `reason`, not `message`. */
const detailOf = (error: Error): string => (error.message !== '' ? error.message : 'reason' in error && typeof error.reason === 'string' ? error.reason : '')

export const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${detailOf(error)}` : String(error))
