# test-leaks

The vitest global teardown that fails a unit or system run which leaves a test process behind. One night of test runs
left 39 orphaned `plugins/processes/src/supervisor/daemon.ts` processes (~3 GB) after their temporary `MAOCODE_HOME`
directories were deleted; the supervisor fix stops that one daemon, and this check makes sure the next kind of leak is
named instead of accumulating.

## What it does

1. `setup` snapshots the live pids before the first test runs (`global.ts`).
2. `teardown` reads `ps -A -ww -o pid= -o command=`, keeps the processes whose `--home` names a temporary home this repo's
   test harnesses made, and reports each one whose home no longer exists.
3. It fails the run with every pid, why it matters, and the exact recovery: `ps -p <pid> -o command=`, then `kill <pid>`
   for the pids you started. It never signals a process itself (executor rule 10), and it fails closed when `ps`, a temp
   root or a harness source cannot be read.

The prefixes come from the harness sources at teardown time (`prefix: '…'` in `*/test/**/*.ts` and
`verification/src/**/*.ts`), so a new test harness is covered without maintaining a list. A home that still exists is
treated as a live test, and a pid present before the run belongs to another session on the same machine: the check
reports what this run leaked, not other runs' leftovers.

## Where it runs

`vitest.config.ts` sets `globalSetup: ['./tooling/test-leaks/global.ts']` on the `unit` and `system` projects. The
`acceptance` project is unchanged: it drives built bundles and its own processes, and a leak check there needs a separate
decision.

## Testing it

The pure parsing and classification live under `TestLeaks` (`leaks.ts`) and are covered by
`test/leaks.test.ts`. To prove the teardown itself fails, add a throwaway test that spawns a detached child with
`--home <a temp home you then delete>` (see the probe described in the commit that added this check), run
`pnpm exec vitest run --project unit <that test>`, and confirm the run exits 1 naming the pid. Remove the test and stop
that exact pid afterwards.
