import { JournalError, RunSuspended, StaleEpoch } from './contracts.ts'

/** What a run body can fail with besides its own errors: the engine's control flow and journal failures. */
export type RunControl = RunSuspended | JournalError | StaleEpoch

export const isRunControl = (error: unknown): error is RunControl =>
  error instanceof RunSuspended || error instanceof JournalError || error instanceof StaleEpoch

/** Kernel refusals (`OperationDenied`, `ApprovalRequired`) carry their text in `reason`, not `message`. */
const detailOf = (error: Error): string => (error.message !== '' ? error.message : 'reason' in error && typeof error.reason === 'string' ? error.reason : '')

/** A tagged error's recovery path (`hint`), when it has one: the run's reason is all a failed run keeps, so it must carry it. */
const hintOf = (error: Error): string | undefined => {
  const hint: unknown = 'hint' in error ? error.hint : undefined
  return typeof hint === 'string' && hint !== '' ? hint : undefined
}

/**
 * A run's failure reason, kept to one human line: `ModelError: <message>`, plus the error's hint (where to fix it) so
 * `runs.get`, `mao runs show` and the CLI's `the turn ended failed: …` all name a recovery (golden rule 4).
 */
export const describe = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  const detail = `${error.name}: ${detailOf(error)}`
  const hint = hintOf(error)
  return hint === undefined || detail.includes(hint) ? detail : `${detail} — ${hint}`
}
