import type { HeldRun } from '@maocode/budgets/contracts'

/**
 * What a budget-wide resume did, in the person's words: how many runs it continued, which it released because they are
 * held no longer, and which it could not continue. One formatter for the one action: Settings › Budgets shows it inline
 * and the palette reports the same words for the same outcome, so the two surfaces cannot drift apart.
 */
export const resumedNote = (outcome: {
  readonly resumed: ReadonlyArray<string>
  readonly released: ReadonlyArray<string>
  readonly failed: ReadonlyArray<{ readonly runId: string; readonly error: string }>
}) =>
  [
    outcome.resumed.length === 0 ? 'No run resumed.' : `${outcome.resumed.length} resumed: ${outcome.resumed.join(', ')}`,
    ...(outcome.released.length === 0 ? [] : [`${outcome.released.length} released, no longer held: ${outcome.released.join(', ')}`]),
    ...outcome.failed.map(failure => `${failure.runId} could not resume — ${failure.error}`),
  ].join(' · ')

/**
 * What one held run's `runs.resume` (a paused one) or `runs.retry` (a refused one) did: the mode says which command ran,
 * and both say where the next call is checked. Shared with the palette's `page.budget.resumerun`, for the same reason as
 * `resumedNote`.
 */
export const resumedRunNote = (resumed: { readonly budgetId: string; readonly runId: string; readonly mode: HeldRun['mode'] }) =>
  `${resumed.runId} ${resumed.mode === 'paused' ? 'resumed' : 'retried'} — its next call is checked against ${resumed.budgetId} again.`
