import { JournalError, RunSuspended, StaleEpoch } from './contracts.ts'

/** What a run body can fail with besides its own errors: the engine's control flow and journal failures. */
export type RunControl = RunSuspended | JournalError | StaleEpoch

export const isRunControl = (error: unknown): error is RunControl =>
  error instanceof RunSuspended || error instanceof JournalError || error instanceof StaleEpoch

export const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))
