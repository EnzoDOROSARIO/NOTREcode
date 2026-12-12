# Plugin config save under load (J19, PI4)

Evidence for [plans/17-verification-debt.md](../../../plans/17-verification-debt.md#L283) PI4: the config-save case of
`apps/web/test/plugins.system.test.ts`, twenty times, while eight CPUs of the box are busy. The case is unchanged; the
scripts and the recorded output next to this file are the deliverable.

Recorded 2026-11-29, 16:28–16:56 UTC.

## What ran and where

The order named the 16-core `vibe-linux` host; no such host answers from this Mac (H10, 2026-11-27, found the same), so
the run used the 12-core Linux box:

|             |                                                                             |
| ----------- | --------------------------------------------------------------------------- |
| Host        | `cachyos-x86_64-alex`, tailscale `100.64.0.21`, 12 CPUs, 15 GiB             |
| Kernel/node | `6.18.65-1-cachyos-lts`, Node v24.21.0 (nix), pnpm 12.23.0                  |
| Browser     | Playwright 1.65.1, `chromium_headless_shell-1255`                           |
| Checkout    | `~/j19/repo` (this branch, `pnpm install --offline --frozen-lockfile`)      |
| Load        | `stress-ng --cpu 8` from `comma` (nix), one process, stopped by its own PID |

Unloaded baseline on that box before the set: the case passes once in 30.8 s (`vitest` test duration).

## The twenty runs: `runs-20x.tsv`

`./run-20.sh 20 8` — the case as it is, 60 s deadline included, stress-ng's eight workers already running when the
first run starts (the script waits for the workers, not for a delay). Load average 15.6 when the set began.

**Pass rate 5/20.** Failures, classified from the logs in [logs/](logs):

| Failure                                                                        | Runs                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------- |
| `Test timed out in 60000ms` (the case's own deadline)                          | 5, 6, 7, 8, 9, 11, 12, 13, 15, 16, 17, 18, 19 (13) |
| `page.goto: Timeout 30000ms exceeded` (Chromium never finished the first load) | 14, 20 (2)                                         |
| `AssertionError` at the save, the sheet or the list                            | none                                               |

Case duration in ms, by outcome:

|             | fastest | median | slowest |
| ----------- | ------- | ------ | ------- |
| Passing (5) | 47 514  | 49 847 | 53 247  |
| All 20      | 40 679  | 60 657 | 61 999  |

Every failing run dies at the deadline with the case still running: the run's 60 s bound, not a wrong or missing
result. The save itself never disagreed with the UI in any of the twenty runs.

## Was it a hang? `runs-deadline-180s.tsv`

Same stress-ng set-up, same case, five runs with the case's deadline lifted (`--testTimeout=180000`); load average
41 when this set began (other work on the box).

**Pass rate 5/5.** Case 30 176, 35 206, 38 951, 47 702 and 59 330 ms. Nothing hangs: under the same contention the case
finishes in 30–59 s, and the pass/fail line is decided only by whether that fits in 60 s.

## The slowest save

Not measured, and it cannot be from outside the case: the case asserts a DOM signal after each click and does not print
a per-step clock, so the only save-level number available without editing the case (outside this order's `Own`) is the
case's own duration above. Two saves happen per run (desktop, then the phone pass the original timeout struck), both
inside that duration.

No span name either: the installation this case drives has the tracing plugin **disabled** — the case asserts it
(`#plugin-list li[data-plugin="tracing"][data-status="disabled"]`) — and such a home has no trace store to read:

```
$ node apps/cli/src/main.ts traces list --home <a dev home with the defaults>
error: the tracing plugin is built in and disabled, so notre traces is not a command
hint: Enable it: notre plugins enable tracing. See what it does: notre plugins info tracing.
```

So there is no `where the wait goes` in stored spans; the overrun is spread over the two full viewport passes of the
case, not concentrated in one operation.

## Verdict for the ledger

PI4's claim (the case "no longer times out with the greeter isolated") does **not** hold at this load on this box: at
8-of-12 CPUs it times out 13 times in 20, always on its own 60 s deadline. It is a budget, not a hang: with the same
contention and the deadline lifted, 5/5 pass in 30–59 s. The save path is not implicated — no run failed on an
assertion. Cheapest fixes, for the lead (both outside this order's `Own`):

1. Split the case into a desktop test and a phone test, so each has the 60 s budget instead of both; or
2. Raise this case's deadline with the measured numbers above as the reason; or
3. Turn the twenty-run set into a `verify:periodic` check ([verification/README.md](../../README.md)) so the rate is
   re-measured on the box rather than recorded once.

## Reproducing

```sh
# on a Linux box with node, pnpm and the Chromium Playwright wants
cd verification/artifacts/plugins-config-save
./run-20.sh 20 8                     # the case, twenty times, under eight busy CPUs
./run-20.sh 5 8 deadline-180s --testTimeout=180000   # the same, deadline lifted
```

`stress-ng` comes from `comma` (nix), so nothing is installed globally, and the script stops only the process it
started, by PID. Each run's own log is `logs/<set>-<n>.log`; `vitest`'s JSON report is written next to it and only its
durations are kept, in the `.tsv`. A skip counts as a failure: a run that never opened Chromium proves nothing.
