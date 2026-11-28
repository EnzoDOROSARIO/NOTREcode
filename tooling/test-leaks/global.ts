import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Option } from 'effect'
import { TestLeaks, TestLeakScanFailed } from './leaks.ts'

/**
 * The vitest global teardown every unit and system run ends with: a process still alive after the run whose command line
 * names a test temporary home the run created is a leak, and so is a temporary home the run created and never removed. One
 * night of test runs left 39 orphaned supervisor daemons (~3 GB) that way, one per deleted `MAOCODE_HOME`, so a run that
 * leaves either behind must not look green.
 *
 * It reports and never kills or deletes (executor rule 10): the message names each pid and path, and the exact recovery. A
 * scan that cannot read the process list or a temporary root fails the run with its reason instead of passing blind — the
 * "doubt is a blocker" rule.
 *
 * What predates the run is another run's leftover. A directory that appeared during the run is blamed only when nothing
 * alive names it and it is older than the grace period: a parallel test run's home is young and has its own processes, so
 * the check never fails a run on someone else's work. Both are still named, as warnings, so they stay visible.
 */

/** `tooling/test-leaks/global.ts` → `tooling/test-leaks` → `tooling` → the repository root. */
const repoRoot = [import.meta.dirname ?? '.', '..', '..'].join('/')

/** A directory younger than this belongs to a run that may still be finishing: never blamed on this one. */
const graceMs = 60_000

const runFailure = (what: string) => (error: TestLeakScanFailed) => new Error(`${what}: ${error.message} ${error.hint}`.trim())

/** The pids and the harness-prefixed directories that exist right now, or a failure naming what could not be read. */
const snapshot = () =>
  Effect.runPromise(
    Effect.all([TestLeaks.pids, TestLeaks.homesUnder(repoRoot)], { concurrency: 'unbounded' }).pipe(
      Effect.map(([pids, homes]) => ({ pids, homes: new Set(homes.map(home => home.path)) })),
      Effect.mapError(runFailure('the test-leak check cannot read what the run started with')),
      Effect.provide(NodeServices.layer),
    ),
  )

/** The directories that outlived the run, out of the ones that appeared during it. */
const leftoverHomes = (fresh: ReadonlyArray<string>, namedByLiveProcess: ReadonlySet<string>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const now = Date.now()
      const judged = yield* Effect.forEach(
        fresh,
        path =>
          fs.stat(path).pipe(
            Effect.map(info => ({
              path,
              // An unknown age is not proof of an old home: only a proven one is blamed (a parallel run's home is young).
              old: Option.match(info.mtime, { onNone: () => false, onSome: date => now - date.getTime() >= graceMs }),
            })),
            // A path that vanished (another run removed it between the two listings) was never a leftover of this one.
            Effect.orElseSucceed(() => ({ path, old: false })),
          ),
        { concurrency: 8 },
      )
      return judged.filter(home => home.old && !namedByLiveProcess.has(home.path)).map(home => ({ path: home.path }))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

export const setup = () => {
  // Taken before the first test runs: another run's leftover is not this run's leak, and its pid must not be blamed.
  const before = snapshot()
  return async () => {
    const known = await before
    const now = await snapshot()
    const fresh = [...now.homes].filter(home => !known.homes.has(home))
    const found = await Effect.runPromise(
      TestLeaks.scan({ repoRoot, createdByRun: new Set(fresh) }).pipe(
        Effect.mapError(runFailure('the test-leak check could not finish')),
        Effect.provide(NodeServices.layer),
      ),
    )
    const leaked = found.filter(entry => !known.pids.has(entry.pid))
    const stale = found.filter(entry => known.pids.has(entry.pid))
    const leftovers = await leftoverHomes(fresh, new Set(found.map(entry => entry.home)))
    const reports = [...(leftovers.length > 0 ? [TestLeaks.homeReport(leftovers)] : []), ...(leaked.length > 0 ? [TestLeaks.leakReport(leaked)] : [])]
    if (reports.length > 0) throw new Error(reports.join('\n\n'))
    // Old leaks are named so they stay visible, but they are not this run's failure: no test run can clean a process that
    // predates it, and failing every run on a shared machine would hide the leak that this run actually added.
    if (stale.length > 0)
      console.warn(
        `[test-leaks] ${stale.length} process(es) from earlier runs still name a test temporary home (pids: ${stale
          .slice(0, 5)
          .map(entry => entry.pid)
          .join(', ')}${stale.length > 5 ? ', …' : ''}); this run did not leak one.`,
      )
  }
}
