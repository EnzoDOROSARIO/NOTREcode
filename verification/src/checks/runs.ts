import { Effect, Path } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * How many seeded schedules a periodic run asks for. A schedule is ~0.3 s on an idle machine, and with the sweep below it
 * must fit the runner's ~5 min cap (`plans/faults.md`'s 2026-11-26 decision): 240 is ~80 s, the sweep ~40 s.
 */
const RUNS = 240

/** vitest's own count of passing tests: a file that was skipped entirely, or collected nothing, reports 0 here. */
const passedOf = (stdout: string) => {
  const count = /Tests\s+(\d+) passed/u.exec(stdout)?.[1]
  return count === undefined ? 0 : Number.parseInt(count, 10)
}

/**
 * `plans/17-verification-debt.md` R7: the two runs fault tests that are too slow for `pnpm test`, on demand or nightly.
 *
 * 1. The exhaustive sweep: a crash armed before every single journal write of five run scenarios (a parked cancel, two
 *    timer wakes, a run timeout, duplicate signals, a cancel that lands after a restart), each ending exactly like the
 *    crash-free run of its own steps (I1–I6). It found B1–B4 and now guards them window by window.
 * 2. The seeded property run: Effect 4.1's `Arbitrary` generates crashes, duplicate signals, clock jumps, a cancel and a
 *    lease steal, and a falsification shrinks to a minimal schedule with a `Replay:` token. 240 schedules is the same
 *    property as the suite's small fixed-seed run (`FAULTS_RUNS` default 8) with a wide net.
 *
 * The normal suites keep the per-window regressions of `test/faults/recovery.test.ts` and that small run, so a journal
 * change still fails fast there; this check is what proves the whole write order.
 */
export const runsFaultSweep: Check = {
  id: 'runs/fault-sweep',
  title: `A crash at every journal write of five run scenarios matches the crash-free run, plus ${RUNS} seeded schedules`,
  cost: 'machine',
  slow: true,
  ledger: 'R7',
  requires: { binaries: ['pnpm'], note: 'Two system test files of real SQLite kernels (~2 min); no provider, host or key.' },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const directory = path.join(context.repoRoot, 'plugins', 'runs', 'test', 'faults')
      const vitest = (options: { readonly file: string; readonly env: Readonly<Record<string, string>>; readonly timeoutMs: number }) =>
        Commands.run({
          command: 'pnpm',
          args: ['exec', 'vitest', 'run', '--project', 'system', path.join(directory, options.file)],
          cwd: context.repoRoot,
          env: options.env,
          timeoutMs: options.timeoutMs,
        })
      const sweep = yield* vitest({ file: 'crash-sweep.system.test.ts', env: { FAULTS_SWEEP: '1' }, timeoutMs: 150_000 })
      yield* Checks.requireThat(sweep.exitCode === 0, `the exhaustive crash sweep exited ${sweep.exitCode}`, Checks.tail(sweep.stdout, sweep.stderr))
      // Five scenarios, the pinned exclusion and the determinism check: fewer means a scenario silently stopped running,
      // which is the one way this check could pass without proving the write order.
      const scenarios = passedOf(sweep.stdout)
      yield* Checks.requireThat(
        scenarios >= 6,
        `the sweep reported ${scenarios} passing tests; its five scenarios, the excluded point and the determinism check must all run`,
        Checks.quote(sweep.stdout, 12),
      )
      const property = yield* vitest({ file: 'crash-schedule.system.test.ts', env: { FAULTS_RUNS: String(RUNS) }, timeoutMs: 180_000 })
      yield* Checks.requireThat(
        property.exitCode === 0,
        `the ${RUNS}-schedule property run exited ${property.exitCode}`,
        Checks.tail(property.stdout, property.stderr),
      )
      yield* Checks.requireThat(passedOf(property.stdout) >= 1, 'the property run reported no passing test', Checks.quote(property.stdout, 12))

      return Checks.passed(
        `a crash before every journal write of five scenarios ended like the crash-free run, and ${RUNS} seeded schedules kept I1–I6`,
        [Checks.quote(sweep.stdout, 4), Checks.quote(property.stdout, 4)].join('\n'),
      )
    }),
}
