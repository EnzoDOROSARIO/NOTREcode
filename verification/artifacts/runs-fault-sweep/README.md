# Fault sweep artifacts (`runs/fault-sweep`)

Evidence for ledger row R7 ([plans/17-verification-debt.md](../../../plans/17-verification-debt.md)):
`pnpm run verify:periodic --only runs/fault-sweep` passed on the commit below, with the report kept verbatim.
The claim it proves is the scoped one [plugins/runs/README.md](../../../plugins/runs/README.md#testing-faults) states,
not "any schedule": a crash armed before **each** journal write of **five named scenarios**, and **240 schedules from
one seed**.

## The run

```sh
NO_COLOR=1 node verification/src/main.ts --only runs/fault-sweep --out verification/artifacts/runs-fault-sweep
```

|                    |                                                                             |
| ------------------ | --------------------------------------------------------------------------- |
| Result             | 1 check passed, 0 failed, 0 skipped (`2026-11-29.json`, `2026-11-29.md`)    |
| Started / finished | 2026-11-29T13:16:03.714Z → 13:16:26.843Z (23.1 s, the check's own duration) |
| Host               | `darwin arm64`, Apple M1 Pro, 10 cores; node 24.21.0, vitest 5.1.1          |
| Commit             | `4634eaf0` (branch `gh20-fault-sweep`) + this bundle (no production diff)   |

The order asked for the 12-core Linux box; no SSH worker is configured in this workspace and the 12-core host resolves
nowhere from here (`ssh m4-pro` → `Could not determine hostname`), so the run is recorded on the Mac executor and the
report names it (`darwin arm64`). Everything the check asserts is platform-neutral SQLite and in-process kernels.

## What the sweep enumerated

`crash-sweep.log`, `FAULTS_SWEEP=1`, 7 passing tests:

1. `cancel-parked`, `timer-wakes` (event wake plus two timer wakes), `run-timeout`, `duplicate-signals` (three
   redeliveries of one event), `cancel-after-restart` (the B4 window): a crash armed before **write 1 through the write
   after which the crashed lifetime has no more writes**, in that lifetime; the test refuses fewer than 15 crash points
   per scenario, and stops at the first `k` where nothing crashed. Each crash point must end exactly like the crash-free
   run of the same steps (I1–I6), with the known-window lists empty since B1–B4 were fixed.
2. `cancel-after-restart` write 1, the one point the sweep excludes by design: the caller's `runs.cancel` is
   interrupted before `INSERT OR IGNORE INTO run_signals`, so no signal exists; pinned, so a change cannot silence it.
3. A crash-free `timer-wakes` schedule run twice: identical journal writes and identical outcome.

`crash-schedule.log`, `FAULTS_RUNS=240`, 1 passing test (`15.5 s`): the property over Effect 4.1's `Arbitrary` — up to
two crashes, up to three duplicate signals, up to three clock jumps (1 s / 1 h / 1 day), an optional cancel clamped
before the first jump, and a lease steal — **240 generated schedules from `FAULTS_SEED=notrecode-faults-1`**. The normal
suite runs the same seed with `FAULTS_RUNS=8`; `FAULTS_RUNS=300` is the plan's idle-machine run and was not run here.

Both logs are verbatim except for the `Actor durable-run received event "resume" in state … with no matching
transition` stderr notice, printed once per crash point by the recovery drive; those lines are dropped so the file
carries the result instead of a thousand copies of one line.

## What this does not prove

- Not "any seeded crash schedule": one seed, 240 drawn schedules. A different seed may still falsify. A falsification
  prints its seed, the shrunk schedule and Effect's `Replay:` token.
- Not a crash at a write of the **crash-free** lifetime of `cancel-after-restart` past its cancel, and not the excluded
  point above; the sweep's `fromWrite` says where each scenario starts.
- Not the timers of another process: the harness parks `timerPollInterval` at one day and jumps the clock instead, so a
  surviving process waking another's deadline is `test/waits.test.ts` and `test/timeouts.test.ts` territory.
- Not a real SIGKILL'd process: the crash is this process' `Statement.CurrentTransformer` refusing the write
  (`test/faults/sql-faults.ts`). `test/crash.system.test.ts` covers a real SIGKILL at two points.

## Reproduce, and the one thing that bites

`CI=true` in the runner's environment makes vitest colorize its summary even through a pipe, and the check reads
`Tests <n> passed` out of that output (`verification/src/checks/runs.ts`). Without `NO_COLOR=1` the check therefore
reports `the sweep reported 0 passing tests` while all seven tests passed (first invocation on this host, 14:15 UTC).
`NO_COLOR=1` is what the scratch checks already set; the check itself should pass it (or read the exit code and the
count some other way) — filed with the verification owner, not fixed here.
