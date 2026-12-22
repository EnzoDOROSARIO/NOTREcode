import * as NodeServices from '@effect/platform-node/NodeServices'
import { testOwnerVariable } from '@notrecode/host/test-owner'
import { Effect, FileSystem, Option } from 'effect'
import { TestLeaks, TestLeakScanFailed, type TemporaryEntry } from './leaks.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The vitest global teardown every unit and system run ends with: a process still alive after the run whose command line
 * names a test temporary home the run created is a leak, and so is a temporary home the run created and never removed. One
 * night of test runs left 39 orphaned supervisor daemons (~3 GB) that way, one per deleted `NOTRECODE_HOME`, so a run that
 * leaves either behind must not look green.
 *
 * It reports and never kills or deletes (executor rule 10): the message names each pid and path, and the exact recovery. A
 * scan that cannot read the process list or a temporary root fails the run with its reason instead of passing blind — the
 * "doubt is a blocker" rule.
 *
 * What predates the run is another run's leftover. A directory that appeared during the run is blamed only when nothing
 * alive names it and it is older than the grace period: a parallel test run's home is young and has its own processes, so
 * the check never fails a run on someone else's work. Both are still named, as warnings, so they stay visible. A process
 * whose own files sit in another checkout is that run's leak for the same reason: several agents run their web tests in
 * their own worktrees on this machine, and each names a `notrecode-web-…` home of the shape ours makes.
 *
 * Every run also makes its temporary directories in a root of its own: setup points TMPDIR (and `NOTRECODE_TEST_RUN_TMPDIR`)
 * at a fresh `mtr-…` directory before any worker or child starts, so a home left in it is this run's, however young, and
 * no shard or checkout sharing the machine's temporary root is ever blamed for it (2026-12-07: shards on the lander failed
 * on homes nobody could place). The root is removed at the end when it is empty, and kept for inspection when it is not.
 */

/** `tooling/test-leaks/global.ts` → `tooling/test-leaks` → `tooling` → the repository root. */
const repoRoot = [import.meta.dirname ?? '.', '..', '..'].join('/')

/** A directory younger than this belongs to a run that may still be finishing: never blamed on this one. */
const graceMs = 60_000

const runFailure = (what: string) => (error: TestLeakScanFailed) => new Error(`${what}: ${error.message} ${error.hint}`.trim())

const runRootVariable = 'NOTRECODE_TEST_RUN_TMPDIR'

/**
 * The projects of one run share one root: each project's setup runs in this main process, so the first one makes it and
 * the last teardown removes it. Kept on `globalThis`, not in the environment: a test that starts a nested vitest passes
 * its environment on, and that run must make a root of its own inside this one.
 */
const runRootKey = Symbol.for('notrecode.test-leaks.run-root')
interface RunRoot {
  readonly path: string
  users: number
}
// SAFETY: only this module writes the key, always a RunRoot, and an absent key reads as undefined as the type says.
const shared = globalThis as typeof globalThis & { [runRootKey]?: RunRoot }

const claimRunRoot = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = shared[runRootKey]
      if (held !== undefined) {
        held.users += 1
        return held.path
      }
      const fs = yield* FileSystem.FileSystem
      const path = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'mtr-' }))

      shared[runRootKey] = { path, users: 1 }
      globalThis.process.env[runRootVariable] = path
      globalThis.process.env['TMPDIR'] = path
      // Every `notre serve` and dev server a test spawns watches this pid and stops once it is gone: a run killed before its
      // finalizers ran left them reparented to init, ~6 GB in swap for days (2026-12-10).
      globalThis.process.env[testOwnerVariable] = String(globalThis.process.pid)
      return path
    }).pipe(
      Effect.mapError(error => new Error(`the test-leak check could not make this run's temporary root: ${error.message} Check TMPDIR and free space.`)),
      Effect.provide(NodeServices.layer),
    ),
  )

/** The last project's teardown removes the run's root when nothing is left in it; a root holding a leak stays to be read. */
const releaseRunRoot = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = shared[runRootKey]
      if (held === undefined) return
      held.users -= 1
      if (held.users > 0) return
      const fs = yield* FileSystem.FileSystem
      const left = yield* fs.readDirectory(held.path)
      if (left.length === 0) yield* fs.remove(held.path, { recursive: true })
    }).pipe(Effect.ignore, Effect.provide(NodeServices.layer)),
  )

const pathOf = (entry: TemporaryEntry) => `${entry.root}/${entry.name}`

/** The pids and every name under the temporary roots right now, or a failure naming what could not be read. */
const snapshot = () =>
  Effect.runPromise(
    Effect.all([TestLeaks.pids, TestLeaks.entries], { concurrency: 'unbounded' }).pipe(
      Effect.map(([pids, listed]) => ({ pids, paths: new Set(listed.entries.map(pathOf)) })),
      Effect.mapError(runFailure('the test-leak check cannot read what the run started with')),
      Effect.provide(NodeServices.layer),
    ),
  )

/** The paths that outlived the run: everything new in its own root, and elsewhere only what is past the grace period. */
const outlived = Effect.fn('test-leaks outlived')(function* (fresh: ReadonlyArray<string>, runRoot: string) {
  const fs = yield* FileSystem.FileSystem
  const now = WallClock.currentTimeMillis()

  return yield* Effect.filter(
    fresh,
    path =>
      // A home in this run's own root is this run's, however young: only one outside it gets the grace period.
      path.startsWith(`${runRoot}/`)
        ? fs.exists(path).pipe(Effect.orElseSucceed(() => false))
        : fs.stat(path).pipe(
            // An unknown age is not proof of an old home: only a proven one is blamed (a parallel run's home is young).
            Effect.map(info => Option.match(info.mtime, { onNone: () => false, onSome: date => now - date.getTime() >= graceMs })),
            // A path that vanished (another run removed it between the two listings) was never a leftover of this one.
            Effect.orElseSucceed(() => false),
          ),
    { concurrency: 8 },
  )
})

/**
 * What the run left, read from two listings. Which of it is a test home takes reading every harness source for its
 * prefix (~4,000 files, 0.3 s on an idle machine and 2 s on a busy one, and it was read three times a run), so the
 * sources are read once, and only when some path outlived the run or some process names a temporary home. With neither,
 * no prefix could change the answer: nothing leaked.
 */
const found = (known: Awaited<ReturnType<typeof snapshot>>, runRoot: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { roots, entries } = yield* TestLeaks.entries
      const output = yield* TestLeaks.processes
      const fresh = entries.filter(entry => !known.paths.has(pathOf(entry)))
      const old = yield* outlived(fresh.map(pathOf), runRoot)
      if (old.length === 0 && !TestLeaks.namesTemporaryHome({ output, roots })) return { leaked: [], foreign: [], leftovers: [] }
      const prefixes = yield* TestLeaks.prefixes(repoRoot)
      const homes = TestLeaks.temporaryHomes({ entries: fresh, prefixes })
      const attributed = yield* TestLeaks.scan({ repoRoot, output, roots, prefixes, createdByRun: new Set(homes.map(home => home.path)) })
      const namedByLive = new Set([...attributed.leaked, ...attributed.foreign].map(entry => entry.home))

      return { ...attributed, leftovers: homes.filter(home => old.includes(home.path) && !namedByLive.has(home.path)) }
    }).pipe(Effect.mapError(runFailure('the test-leak check could not finish')), Effect.provide(NodeServices.layer)),
  )

const judge = async (known: Awaited<ReturnType<typeof snapshot>>, runRoot: string) => {
  const { leaked: named, foreign, leftovers } = await found(known, runRoot)
  const leaked = named.filter(entry => !known.pids.has(entry.pid))
  const stale = named.filter(entry => known.pids.has(entry.pid))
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
  // A parallel agent's run in another worktree names temp homes of the same shape, and this machine runs several at
  // once: those pids are that run's to stop, so they are named here and never fail this one.
  if (foreign.length > 0)
    console.warn(
      `[test-leaks] ${foreign.length} process(es) from another checkout name a test temporary home this run saw appear (pids: ${foreign
        .slice(0, 5)
        .map(entry => entry.pid)
        .join(', ')}${foreign.length > 5 ? ', …' : ''}); that run leaked them, not this one.`,
    )
}

export const setup = async () => {
  const runRoot = await claimRunRoot()
  // Finished before the first test runs: another run's leftover is not this run's leak, and what a quick test leaves must
  // not pass for older than the run because the listing was still going (one `ps`, 20 to 40 ms).
  const before = await snapshot()
  return async () => {
    try {
      await judge(before, runRoot)
    } finally {
      await releaseRunRoot()
    }
  }
}
