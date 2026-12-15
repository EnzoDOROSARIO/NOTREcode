import { Effect } from 'effect'
import { turnSummaryContributions } from '../turn-summary.ts'
import type { ContributionDomain } from './sources.ts'

/** The one-line turn summary and the per-call tool timing, read back from the thread's messages and the run journal. */
export const turnSummaryDomain: ContributionDomain = {
  file: 'turn-summary.ts',
  order: 1,
  build: sources => Effect.map(turnSummaryContributions(sources.turnSummary), contributions => [...contributions]),
}
