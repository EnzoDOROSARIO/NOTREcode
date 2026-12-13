import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/fleet/README.md` Open 1 and `plans/14-gap-audit.md` L17: "everything ran on one machine over loopback… two
 * machine benchmark and a real remote acceptance run" missing. This is the loopback stand-in the same READMEs ask for:
 * the two-process acceptance criteria, run as their own project (never by `pnpm test`). A real second machine stays
 * manual (`plans/17-verification-debt.md`, row F1).
 */

export const loopbackTwoProcesses: Check = {
  id: 'fleet/loopback-two-processes',
  title: 'Two real processes share a thread and a shard over loopback (acceptance 9 and 10)',
  cost: 'machine',
  ledger: 'F1',
  requires: { binaries: ['pnpm', 'jj', 'git'] },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'pnpm',
        args: [
          'exec',
          'vitest',
          'run',
          'verification/acceptance/test/09-fleet-tool-on-second-machine-recovers.test.ts',
          'verification/acceptance/test/10-two-installations-share-thread.test.ts',
        ],
        cwd: context.repoRoot,
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the two-process acceptance run exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(/\b2 passed\b/u.test(result.stdout), 'the run did not report both criteria passing', Checks.quote(result.stdout, 12))

      return Checks.passed('a coordinator and two worker processes over loopback, and two installations sharing one thread', Checks.quote(result.stdout, 10))
    }),
}
