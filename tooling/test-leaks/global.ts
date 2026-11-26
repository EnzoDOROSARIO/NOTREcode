import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect } from 'effect'
import { TestLeaks, TestLeakScanFailed } from './leaks.ts'

/**
 * The vitest global teardown every unit and system run ends with: a process still alive after the run, whose command
 * line names a test temporary home this run deleted, is a leak. One night of test runs left 39 orphaned supervisor
 * daemons (~3 GB) that way, one per deleted `MAOCODE_HOME`, so a run that leaves one behind must not look green.
 *
 * It reports and never kills (executor rule 10): the message names each pid and the exact recovery. A scan that cannot
 * read the process list fails the run with its reason instead of passing blind — the "doubt is a blocker" rule.
 */

/** `tooling/test-leaks/global.ts` → `tooling/test-leaks` → `tooling` → the repository root. */
const repoRoot = [import.meta.dirname ?? '.', '..', '..'].join('/')

const runFailure = (what: string) => (error: TestLeakScanFailed) => new Error(`${what}: ${error.message} ${error.hint}`.trim())

const snapshot = () =>
  Effect.runPromise(
    TestLeaks.pids.pipe(Effect.provide(NodeServices.layer), Effect.mapError(runFailure('the test-leak check cannot snapshot the running processes'))),
  )

const scan = () =>
  Effect.runPromise(TestLeaks.scan({ repoRoot }).pipe(Effect.provide(NodeServices.layer), Effect.mapError(runFailure('the test-leak check could not finish'))))

export const setup = () => {
  // Taken before the first test runs: another run's leftover is not this run's leak, and its pid must not be blamed.
  const known = snapshot()
  return async () => {
    const leaked = await scan()
    const pids = await known
    const fresh = leaked.filter(named => !pids.has(named.pid))
    const stale = leaked.filter(named => pids.has(named.pid))
    if (fresh.length > 0) throw new Error(TestLeaks.leakReport(fresh))
    // Old leaks are named so they stay visible, but they are not this run's failure: no test run can clean a process
    // that predates it, and failing every run on a shared machine would hide the leak that this run actually added.
    if (stale.length > 0)
      console.warn(
        `[test-leaks] ${stale.length} process(es) from earlier runs still name a deleted test temporary home (pids: ${stale.map(named => named.pid).join(', ')}); this run did not leak one.`,
      )
  }
}
