import { Effect } from 'effect'
import type { StaleEpoch } from './contracts.ts'

/**
 * What a turn's starter does with the `StaleEpoch` its drive ends on: another process took the run and goes on with it (a
 * server handed over, a lapsed lease), so nothing failed here and one plain line names the run.
 */
export const continuedElsewhere = (error: StaleEpoch) => Effect.logInfo(`run ${error.runId} moved to another process, which continues it`)
