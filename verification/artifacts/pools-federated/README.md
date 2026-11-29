# Pools federated test, fifty times on a loaded box (plans/17 PL3)

PL3 asked whether `plugins/pools/test/federated.test.ts` is stable: an earlier failure in ~25 suite runs went
uncaptured, so this run repeats the file fifty times in one loop while other executors share the machine, and keeps
every run's whole output.

| Field    | Value                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------- |
| When     | 2026-11-29 15:43–15:52 CET                                                                               |
| Host     | `cachyos-x8664-alex`, x86_64, 12 cores, 1812 tasks at the start of the loop                              |
| Revision | `aa15c8df` (`main@origin`), node `v24.21.0`                                                              |
| Command  | `verification/artifacts/pools-federated/run-50.sh` (`RUNS=50`)                                           |
| Raw log  | [`run-50.log`](run-50.log), one `--- run NN` header per run then that run's output with colours stripped |

## Result: 46 of 50 runs exited 0, and the four failures are not timing

| Run | Exit | Wall    | What failed                                                                    |
| --- | ---- | ------- | ------------------------------------------------------------------------------ |
| 18  | 1    | 6995 ms | Both tests green; the test-leak teardown named another worktree's fleet worker |
| 26  | 1    | 7379 ms | The model-call test's ledger assertion, line 78: row order                     |
| 32  | 1    | 3895 ms | Same ledger assertion, line 78: row order                                      |
| 36  | 1    | 4331 ms | Both tests green; the test-leak teardown named another worktree's fleet worker |

Every run ran both tests: 50 file runs, 50 passes of "reciprocity refuses a peer across the wire", and the
model-call test passed in 48 of 50.

The file's own timing, against the 10 s budget at
[federated.test.ts:42](../../../plugins/pools/test/federated.test.ts):

| Measure                          | Min     | Median  | Max      |
| -------------------------------- | ------- | ------- | -------- |
| Model-call test                  | 361 ms  | 484 ms  | 689 ms   |
| Whole file (vitest, 2 tests)     | —       | —       | 833 ms   |
| Whole `pnpm exec vitest` process | 3263 ms | 4782 ms | 12609 ms |

Load average (`/proc/loadavg`, sampled before every run): 1 min 10.44 → 25.01, 5 min up to 15.58, 15 min up to
12.92; the loop ended at 17.59 / 15.58 / 12.92 on 12 cores, with other executors' suites running throughout. No
run reported a test or hook timeout, and the 10 s budget was never close: the slowest single test used 689 ms of
it, 7 %. The slowest _run_ (run 22, 12609 ms) spent its time outside the tests — vitest reported `Duration 9.76s
(transform 62%, import 21%, tests 10%)`, i.e. the machine was compiling the module graph, not the loopback hops.
That is why the timeout must not be raised: the budget is not what these fifty runs stress.

## Failure 1 (runs 26 and 32): the test sorts its expectation with `localeCompare`, the plugin with `.sort()`

`pools.ledger` orders its rows by code unit: `names` is sorted with a bare `.sort()`
([plugin.ts:529](../../../plugins/pools/src/plugin.ts)). The test builds the expected array from the two random
DIDs and sorts _that_ with `localeCompare`
([federated.test.ts:83](../../../plugins/pools/test/federated.test.ts)). The two comparators disagree exactly
when the first differing character of the two DIDs is a case pair, and `did:key` strings are random key material:
each run draws two fresh DIDs, so the same test passes or fails by luck, not by load.

Checked against both captured pairs (`node -e`, code-unit sort against `localeCompare` under this machine's
default locale):

| Run | First-differing characters | Code-unit order (= what `pools.ledger` returned) | `localeCompare` order (= what the test expected) |
| --- | -------------------------- | ------------------------------------------------ | ------------------------------------------------ |
| 26  | `V` vs `b`                 | alice, bob                                       | bob, alice                                       |
| 32  | `J` vs `e`                 | alice, bob                                       | bob, alice                                       |

A simulation of 20000 random DID pairs on this machine puts the disagreement at 18 %, which predicts ~9 failures
in 50 runs; the loop's 2 is lower, so the exact rate is unsettled — the mechanism is what the two captured pairs
prove, and only a longer loop would pin the rate down. This is a defect in the test's comparison, not in `pools.ledger`,
and the fix belongs to whoever owns the file: sort the expected rows the way the operation documents (code
unit), or compare as a set — do not raise anything.

## Failure 2 (runs 18 and 36): the leak teardown blamed a concurrent run in another worktree

Both runs passed both tests and then failed at
[tooling/test-leaks/global.ts:72](../../../tooling/test-leaks/global.ts) with

```
1 process(es) survived this test run, still naming a test temporary home this run deleted:
  1737433  …/node /home/astahmer/wt/gj13-stale-reply/plugins/fleet/src/worker-main.ts --url ws://127.0.0.1:41451
           --id process-1 --home /tmp/maocode-fleet-workers-3CPHdk/process-1
```

(run 18: pid 1729169, `/home/astahmer/wt/gj13-stale-reply/…`, home `/tmp/maocode-fleet-workers-cJHolJ/process-1`.)

The pid is a fleet worker started from the `gj13-stale-reply` workspace — another executor's run — whose
`maocode-fleet-workers-*` home that run had already removed. It is not a child of this test: `federated.test.ts`
starts two installations in-process and no fleet worker. The teardown excuses pids it saw before the run started
(`known.pids`) and homes younger than a 60 s grace
([global.ts:20](../../../tooling/test-leaks/global.ts)), but a process another worktree's concurrent run starts
_after_ this run's snapshot, naming a home its own run just deleted, looks exactly like a leak of this run.

## What this does not show, and what is missing

- No trace of a slow hop: no run failed on time, so there was no slow hop to trace, and the test's two homes are
  `makeTempDirectoryScoped` directories that the test removes when its scope closes — `mao traces list` has no
  home left to read. Capturing a trace after a failed run needs the harness to keep its home (a `TMPDIR` the test
  keeps, or a home the test names), which is a change to the test, not to this artifact.
- The run did not try to reproduce Failure 1 deliberately; two of fifty runs drew the unlucky DIDs on their own.
- Not reproduced here: the ~4 s per-run floor. It is vitest boot (transform and import) on a box at load 18–25,
  not the test.

## Proposals for the lead (nothing was edited here)

1. PL3 stays open: the file is not proven stable. The cause is named now, with output.
2. Fix `federated.test.ts`'s expectation ordering (its owner, not this order) and re-run this loop; 50/50 with no
   assertion failure would close PL3, unless the leak teardown fires again.
3. The leak teardown needs to tell a _concurrent_ run in another worktree from this run's leak: a pid whose
   command line names another checkout's file, or a home that a live process names, is not this run's child.

Reproduce: `verification/artifacts/pools-federated/run-50.sh` (writes `run-50.log` beside itself, `RUNS` defaults
to 50). It stops nothing and deletes nothing; run it on an idle machine for a clean-load baseline.
