# Landing refusals: from 46 % to ≤ 15 %

Status: built, 2026-12-23; the switch of C1 waits for the owner. Written 2026-12-13. Owner ask: the landing queue refuses too many lines; bring the refusal rate (refused /
(refused + pushed) gate entries) to ≤ 15 % with no gate longer. Wait time is already fixed (first qadd → push p50 9.0 min
since 16:00 on 2026-12-13, was 69.6). Logic goes to Effect TypeScript in `plugins/integration-queue`, not to shell.

## 1. Measured

Each refusal in the fleet ledger since 2026-12-11 was tagged by a classifier that joins the ledger, the per-gate records
and the queued commit of each line with its `jj diff` (the script lives with the lead's tools). Its rules are
heuristics, and both council seats found them biased toward "already on main" (fingerprints cut at 160 characters;
touching the test's package is not used in that decision): read the main-red row as suspects, not proven saves.

| Window                | Refusals | Pushes | Rate   |
| --------------------- | -------- | ------ | ------ |
| 2026-12-11 → 12-13    | 290      | 340    | 46.0 % |
| 2026-12-13            | 109      | 67     | 61.9 % |
| 2026-12-13 from 16:00 | 22       | 12     | 64.7 % |

| Class (since 2026-12-11)               | n   | Share  | 12-13 | From 16:00 |
| -------------------------------------- | --- | ------ | ----- | ---------- |
| conflict with a line that landed first | 72  | 24.8 % | 10    | 0          |
| red already on main (suspect)          | 55  | 19.0 % | 35    | 15         |
| infra or timeout                       | 52  | 17.9 % | 13    | 0          |
| static, catchable before qadd          | 44  | 15.2 % | 23    | 1          |
| the line's own real red                | 41  | 14.1 % | 23    | 5          |
| flaky                                  | 14  | 4.8 %  | 0     | 0          |
| stale generated files or captures      | 5   | 1.7 %  | 5     | 1          |
| other                                  | 7   | 2.4 %  | 0     | 0          |
| caused by a sibling in the same batch  | 0   | 0 %    | 0     | 0          |

Findings:

1. Main took about 75 commits between 18:21 and 21:47 on 2026-12-13 and none came through the queue. They turned main red
   on `apps/cli/test/core-commands.test.ts`, `apps/cli/test/cli-output-inventory.test.ts`,
   `packages/sdk/test/browser-bundle-size.test.ts` and the agents-md check, each refusing 2 to 5 lines.
2. Those reds slipped past the gate's known-reds filter because `record_answer` in `tooling/land-queue/land-git.sh`
   trusted main-check's recorded green for any test file whose own source had not changed since the record. Tree guards
   read the whole tree, and any test reads its imports and data. `cli-output-inventory.test.ts` had not changed since
   12:00 and was red on main.
3. Infra refusals are already gone since the requeue and scoped re-gate went live (16:20–17:25): 0 of 22 since 16:00.
4. No batch broke itself: batching and bisection are not the problem.
5. Target arithmetic: on the 3-day base, ≤ 15 % needs about 230 of 290 refusals avoided (79 %).

## 2. Outside views

A need-only prompt (the problem and the numbers, nothing about our design) went to DeepSeek 4.1 Flash and GPT 6.3 Astra.

| Rank | Flash                                                            | Astra                                                                                |
| ---- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1    | the queue rebases, tests speculatively, publishes serially       | everyone goes through the queue; confirm a base red once per fingerprint, hold, fix  |
| 2    | main health: auto-revert, compare to cached main status          | remove shared write hotspots (one keyed record per change instead of appending)      |
| 3    | the gate's exact checks and tree guards before submitting        | the gate's own check plan as one mandatory pre-submit command                        |
| 4    | classify infra failures, bounded retries                         | infra recovery is not a code rejection                                               |
| 5    | baseline-aware tree guards                                       | fix recurring flakes by signature                                                    |
| Not  | the full suite on every gate; more machines                      | batch splitting or bisection; retry until green                                      |

## 3. What the best systems do

| System                                           | Technique                                                                                   | Our row               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- | --------------------- |
| Chromium CQ                                      | retry the failing shards with the patch, then rerun them without it; fail only red with, green without | main red, flaky |
| git-mq                                           | a hook blocks direct pushes: the queue is the only writer to main; small failure cards     | main red              |
| GitHub merge queue                               | each merge group is tested on the latest main                                               | main red, conflicts   |
| Uber SubmitQueue                                 | a conflict analyzer over pending changes                                                    | conflicts             |
| Zuul, Bors/Homu                                  | speculative test of the merged state, serial publish                                        | already have it       |
| Google TAP presubmit, Chromium `git cl presubmit` | the same checks on upload as at submit                                                     | static, own, stale    |
| Aviator, Mergify                                 | do not reset the queue on a flake                                                           | flaky (rerun-alone exists) |
| GitLab changelog entries                         | one file per change instead of appending to a shared document                               | docs conflicts        |
| Meta predictive test selection                   | learned selection                                                                           | none: gate time is fine |

## 4. Council

One round, GPT 6.3 Astra and Claude Opus 5.5, both 6/10. They agreed:

1. The missing first move is a tree-health circuit breaker: a confirmed base red holds ordinary dispatch, a gated fix or
   revert goes to the head, held lines wake once on a verified green main.
2. Keeping main from going red at the source (S2) comes first.
3. The first projection double-counted: infra was already fixed, S1 and S2 overlap.
4. Report the first-attempt pass rate and refusals per landed line beside the rate; a hold is not a save unless
   throughput holds.
5. Proof bar: shadow each decision and show ≤ 15 % on a fresh cohort, with gate p95, time to land and escaped
   regressions no worse.

Disagreement, waive or hold on a confirmed base red: Astra always holds; Opus waives when the line touches none of the
red's inputs and holds only when it does (Chromium CQ). `DECIDED` (lead, 2026-12-13): the dependency-scoped rule, since
always holding piles up waits while main is red.

## 5. Slices

| #   | Slice                                                                                                                                                                                                                                       | Avoids (3-day base, shadow-measure)              | Owner                                       | Status                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------- | ---------------------------------------------------------- |
| C1 | Circuit breaker and a status per main sha (red test ids, static fingerprints without line numbers); a confirmed base red holds lines that touch its inputs, a fix line goes to the head, held lines wake once on a green sha, 2 h anti-starvation cap | the main-red suspects S1 still reruns | `plugins/integration-queue` (land-10x-b) | Built (3c060b24, 40c25f7b), runs as `hold_on_red=shadow`. Recommendation: never switch it on (measured below); the switch in `landq.conf` is the owner's |
| S1  | `base-reds`: main-check's record answers only when written on the base, or on an ancestor with no toolchain change, for a non-guard file whose modules, reads, probes and listed folders stayed untouched; else the base rerun decides     | 20–45 of 55 suspects                              | `plugins/integration-queue/src/base-reds.ts` | `DONE` (main, 2026-12-20)                                   |
| S2  | Direct pushes run the gate plan first: `node --run test:remote -- preflight` (tree guards and `checks.select`) before every direct push; by hand until S3 lands. No GitHub ruleset: the owner declined extra friction on PR merges       | main reds at the source                           | lead process                                | `DECIDED`                                                   |
| S3  | The gate plan as preflight; the stamp binds base sha, merged tree, check plan and toolchain; qadd logs what it would refuse (shadow) before `LANDQ_PREFLIGHT_STAMP=enforce`                                                                 | ~60–75 (static 44, own 41, stale 5)               | `tooling/preflight`, qadd intake            | `DONE` (main, 2026-12-20)                                   |
| S1b | Static steps refuse only on diagnostics the same step does not show on the base (file, rule, message; no line numbers)                                                                                                                     | ~20 lint and features suspects                    | static verdict, to TypeScript               | Built (2c96c46c, 926956bd) |
| S4b | qadd-time mergeability against `main@origin`: refuse at qadd with the conflicting files                                                                                                                                                     | moves up to 48 source conflicts before the queue  | qadd intake                                 | `landed` 84cf2964                                           |
| S4a | Auto-resolve docs-only and generated conflicts | none left: 0 of the 12 conflicts of 12-22 were docs only, 12-23 had no conflict | `tooling/land-line` | `REJECTED` 2026-12-23 (measured): the merge tool merges Markdown, `5c105ccc4163` and `5bb28976ceda` rebuild a conflicting lockfile, S4b refuses the rest before the queue |
| S5  | Infra failures requeue, never refuse                                                                                                                                                                                                         | already realised                                  | —                                           | done                                                        |
| S6  | Flakes by signature, with an owner and an expiry                                                                                                                                                                                             | ~5–10                                             | `flake-advice.ts`                           | mostly live                                                 |
| T1 | Gate time (PR #36, 2026-12-18; council Opus, Astra, Flash): the system step stops its non-own files at `LAND_SYSTEM_DEADLINE` and lands with `untested N system`; the plan prices a file at its slowest of 3 kept runs × 1.4 contention, untimed at the book p75, and defers reached-not-own files; a lone line is refused on its first timeout | 2 of the 3 over-budget gates per chunk | `tooling/land-queue`, `landing-verdicts.ts` | Built; falsifier (>10 % of the system gates hit the 600 s kill, or p90 actual ÷ planned system wall > 1.3) did not fire: 3 kills after a full budget at the system step (12-21 20:15 and 20:27, 12-23 00:37) beside 283 recorded system gates (12-21 12:35 to 12-23 18:27), p90 1.09 and at most 1.21 over the 35 verdicts that print a plan |
| T2 | Predict a whole gate from recorded step times before the first attempt (shadow first), and advise a split at enqueue when the line's own system files exceed the budget | 1 gate in 134 verdicts on 12-23 | `landing-fit.ts`, qadd intake | `REJECTED` 2026-12-23 (measured): T1 and T4 leave one over-budget gate a day to predict (12-23 00:37, a lone line), and line 3151's fix now packs a line's own system files inside the wall |
| T3  | Lower `LAND_TEST_BUDGET` (900) to the gate budget | — | — | `REJECTED`: it counts recorded serial seconds (about 75–130 s of wall), not wall time |
| G1 | Gate oddity (2026-12-21): megaland pass 6 (seq 2703) logged features green while `node --run features:check` exits 1 on its result `8e4c5646` (3 stale proof names, goals cap 1 > 0, surfaces 131 > 130); the lander then excused 11 lines as main red | the main red that held 2636–2684 | `tooling/land-queue` features step | `DONE` 2026-12-23. The lander never gated that tree: pass 6 was assembled and pushed by hand (its ledger row says `owner-pushed`), and `typecheck` was red on the same result. S2 is the rule for such a push. The lander had a hole of the same kind, now closed: after repairing generated files it kept a green features answer about the tree before the repair (`derived-preflight-stub.sh`, part `features`) |
| T4 | Budget per bisection gate (2026-12-21): of the last 120 verdicts 37 were host-failed, and 31 of those were the 600 s budget killing a batch that had split after `BATCH_FAILED`, after 1–2 lone gates of 220–290 s. Each `BATCH_FAILED`/`GATE_RECORD` line now starts the next gate's budget | 31 of 37 host failures | `landing-lane.ts` | Built, `l-e387-bisect-budget` (seq 2819), holds. Before it, 12-21 12:42 to 19:44, all 21 kills with a log block had split. After it went live (20:27), 2 of 12 had: at 12-21 20:52 (23 min in) and 12-22 08:16 (27 min in, its last gate alone 667 s), both long past the first gate's budget. Read literally the falsifier fired once, at 20:52; the failure it stands for, a gate killed for its siblings' time, did not |

Projection: the infra fix already live plus S1, S1b and S3 leave about 25 % on the 3-day base. Reaching ≤ 15 % needs C1
and S2 to stop main reds at the source and S4b to move conflicts before the queue.

## Measured again, 2026-12-23

Refused / (refused + pushed), read from the fleet ledger on 12-23 at 18:30:

| Window            | Pushed | Refused | Rate   |
| ----------------- | ------ | ------- | ------ |
| 12-18             | 190    | 98      | 34.0 % |
| 12-19             | 188    | 127     | 40.3 % |
| 12-20             | 199    | 121     | 37.8 % |
| 12-21             | 199    | 152     | 43.3 % |
| 12-22             | 158    | 68      | 30.1 % |
| 12-23 until 18:30 | 113    | 21      | 15.7 % |
| last 200 verdicts | 158    | 42      | 21.0 % |
| last 100 verdicts | 89     | 11      | 11.0 % |

The last 100 verdicts (since 12-23 04:07) are under the 15 % target; the whole day is 0.7 points over it. One day is a short window:
measure a week before calling it held. The refusals of 12-23 by first red step: tests 8, system 4, lint 3, typecheck 2, other 2,
fmt 1, regen 1. Conflicts went from 37 on 12-21 to 12 and then 0.

The hold on a red main (C1) in shadow, 12-14 to 12-23: it would have held 947 lines. 530 of them were pushed at their next verdict, 388
were refused, and in 2 of those the refusal names a file the hold was about (a ledger row names only the first red, so 2 is a lower bound).
It would delay more lines than it could save, and S1 and S1b already excuse a red that main has.

## Resume here

2026-12-23: every row is built, done or rejected with its number. Left: the owner's word on `hold_on_red` (recommended: off, then
delete the hold), and the rate over a week. After both, this file goes: its living facts are in
[the plugin README](../../plugins/integration-queue/README.md) and [tooling/land-queue](../../tooling/land-queue/README.md).

- [ ] A red batch names its failing step or test while it is being split, in the queue's status and in `gates.jsonl`.
      Seen 2026-12-24 (seqs 3347, 3350, 3352, 3353): the status said `new reds ?` for 24 minutes and no row was written, while
      two lint findings were the whole cause. The split branch at the end of `land` in `land-git.sh` prints `BATCH_FAILED` and
      gates the halves without `gate_record`. Also: a line marked withdrawn while it runs (its corrected version is queued) is left
      out of the next split and of every new gate of that batch; the gate that is running is not stopped. Planted case: a batch
      of four with one withdrawn is gated again as three. Owner: the landing-plan thread, after its clean-links line. ^b7t3nw9r
- [ ] **NOT STARTED** A jj write of the land tool that meets a busy `.git/index.lock` can be repeated safely when it moves git's HEAD.
      Measured 2026-12-26 in a scratch repository, jj 0.46.0 and 0.48.0: a describe of the parent of a colocated workspace's `@`
      moves HEAD, then fails on the lock (exit 1), and the next jj command takes the half-done write for a second copy of the
      change. The retry in `write` (`tooling/land/jj.ts`) then fails with "Change ID is divergent" although the lock is gone:
      loud, but a person has to abandon a copy. Not checked: whether a landing meets it, since the land workspace may have no git
      folder of its own; and whether jj knows the fault. ^jjhdlk48
