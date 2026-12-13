# Delegation and workflow limits: evals (2026-12-06/07)

Question (owner): do the delegation and workflow limits — `agent.delegate` tasks per call (8; a pending change makes it
the setting `delegation.maxTasks`, default 16), `delegation.maxDepth` (2), `workflows.run` concurrency (default 2, max 8;
pending default 4) — have the right defaults? And what nudges an orchestrator agent to plan parallel work like a
sequence graph and actually use `agent.delegate` / `workflows.run`?

Model: DeepSeek V4.1 Flash (`opencode-go/deepseek-v4.1-flash`) on the OpenCode Go Mathias API account
(`notre accounts add --kind api --provider opencode-go --secret secret:OPENCODE_GO_MATHIAS` in each run's home).
Harness: `notre evals run` (plugins/evals): one scratch home and workspace per run, one run at a time, 600 s per turn, on
emi (Linux test host, load < 10 at each plan's start). Eval set, plans, runner and raw results:
[verification/evals/delegation-limits](../../verification/evals/delegation-limits). 51 runs, about $1.35 in all.

## Recommendation

1. **`workflows.concurrency`: default 4** (the pending change), max 8. Only concurrency 4 and 8 passed both tasks; 4
   was the fastest and cheapest of the workflow settings (mean 272 s, $0.033 a run) and 8 cost twice as much for no gain.
2. **`delegation.maxTasks`: 8, not 16, and raise `delegation.maxChildren` to match (6 → 8).** Today `maxChildren` (6)
   refuses every 8-task call before `maxTasks` is read, so a default of 16 would be unreachable. More children at once
   did not finish sooner here: 4 tasks per call passed 2/2, 8 and 16 passed 1/2 each, every failure a provider 429.
3. **`delegation.maxDepth`: keep 2, do not raise it.** Depth 1 finished three-packages with 3 children; depth 2 and 3
   started 16–19 threads for the same task, twice the cost, and lost more runs to rate limits.
4. **Raise the default `models.retry`** (2 retries, 1 s → 2 s) to about 6 retries, 2 s base, 30 s cap: with the default,
   7/7 delegating runs failed on 429s; with the longer backoff, 12 of 20 passed.
5. **Do not put the sequence-graph nudge in the default agent's prompt**: Flash planned the graph and then, correctly,
   kept work it could finish in one turn (0 subagents, +20 % tokens). Delegation happens only when the agent is a
   coordinator that may not edit files: ship that as a coordinator role/preset, not as advice to the default agent.

## What had to be fixed first

1. **`notre -p` exited before its subagents.** A headless turn that called `agent.delegate` ended when the coordinator
   rested; the children were left `running` in the journal (or resumed later in another process) and the delegation
   report never fired, because nothing supervises triggers in a one-shot process. An eval of delegation measured only
   the coordinator's first turn. Fixed in `fix(cli): notre -p waits for the subagents its turn delegated` (regression test
   in `apps/cli/test/headless.system.test.ts`: on main the answer is the delegating turn's "Delegated; ending my turn.",
   with the fix the woken turn's).
2. **`maxChildren` (6) is checked before the task count.** `agent.delegate` refuses a call when
   `open children + tasks > delegation.maxChildren`, so with the defaults an 8-task call is always refused: the model
   read `8 children … would exceed 6` and retried with 6.
3. **The default model retry is shorter than the provider's rate-limit window.** Parallel subagents on one OpenCode Go
   key burst past its request rate; a 429 that outlives 2 quick retries fails the turn — the coordinator's own turn too,
   which then ends `failed` whatever its children did.
4. Eval rows now count the subagent threads each run started (`subagents`) and carry the run's failure reason.

`delegation.maxTasks` and `workflows.concurrency` are not on main yet: for these runs the eval host's copy carried a
throwaway patch adding both as settings (`maxTasks` checked per call with the schema cap lifted to 32; `concurrency` the
default when a `workflows.run` call names none). It was not committed: the pending change provides them.

## Eval set

Six tasks with deterministic checkers (`.notrecode/evals/dl-*.eval.json`; each fixture fails its scorers and the scripted
solution passes them, `plugins/evals/test/project-tasks.test.ts`):

| Task                   | Shape                                  |
| ---------------------- | -------------------------------------- |
| `dl-fix-eight-modules` | independent edits: 8 one-bug modules   |
| `dl-three-packages`    | nested fan-out: 9 stubs in 3 packages  |
| `dl-service-errors`    | research fan-out: 6 services' logs     |
| `dl-locale-fill`       | independent edits: 6 locale files      |
| `dl-spec-client`       | pipeline: step 2 needs step 1's answer |
| `dl-single-rename`     | should not be split: one rename        |

## Does delegating help on these tasks?

`plans/core.json`, one run per task and configuration (`results/core-*.json`, `results/core-delegate-*.json`). Mean
seconds per run; tokens and cost are totals over the six tasks; subagents counts child threads that spent tokens.

| Config                           | Pass | Mean s | Input | Output | Cost   | Subagents |
| -------------------------------- | ---- | ------ | ----- | ------ | ------ | --------- |
| solo (delegation, workflows off) | 6/6  | 36     | 442k  | 13.3k  | $0.020 | 0         |
| default prompt                   | 6/6  | 33     | 450k  | 13.3k  | $0.020 | 0         |
| nudge                            | 6/6  | 39     | 507k  | 16.7k  | $0.024 | 0         |
| delegate (coordinator)           | 2/6  | 167    | 5158k | 204.5k | $0.207 | 61        |

`delegate` per task: fix-eight-modules passed in 143 s for $0.027 (16 child threads) against 24–34 s and $0.002–0.004
alone; single-rename passed but split a one-file rename into 4 children (98 s, $0.018 against 23 s, $0.002);
three-packages, service-errors and locale-fill ended `failed`; spec-client completed but nobody wrote the README line
its pipeline's last step owned. On tasks this size a single Flash turn finishes everything in under a minute for well
under a cent; delegation costs about 10× the tokens and 5× the time, and loses runs to rate limits. The extra input is
the children's: each one re-reads the system prompt, the tool catalog and the files it needs.

## The limits

`plans/limits.json` (`results/limits-*.json`): the `delegate` instruction with each `delegation.maxTasks`, the
`workflow` instruction (one `workflows.run` call, do not edit yourself) with each `workflows.concurrency`, on the 8-way
edit task and the 6-way research task, with `models.retry` 6 × 2 s → 30 s. Each cell: outcome, time, cost (child
threads).

| Config                   | Pass | dl-fix-eight-modules   | dl-service-errors         | Mean s | Cost   |
| ------------------------ | ---- | ---------------------- | ------------------------- | ------ | ------ |
| maxTasks 4               | 2/2  | pass 197 s $0.038 (15) | pass 148 s $0.046 (7)     | 173    | $0.083 |
| maxTasks 8, children 8   | 1/2  | 429 62 s $0.006 (5)    | pass 155 s $0.022 (3)     | 109    | $0.027 |
| maxTasks 16, children 16 | 1/2  | 429 101 s $0.019 (13)  | pass 168 s $0.017 (2)     | 135    | $0.036 |
| workflows 1              | 1/2  | 429 129 s $0.029 (20)  | pass 333 s $0.030 (9)     | 231    | $0.059 |
| workflows 2              | 1/2  | pass 523 s $0.058 (25) | timeout 630 s $0.123 (29) | 577    | $0.181 |
| workflows 4              | 2/2  | pass 193 s $0.025 (18) | pass 350 s $0.041 (10)    | 272    | $0.066 |
| workflows 8              | 2/2  | pass 361 s $0.053 (26) | pass 573 s $0.086 (21)    | 468    | $0.139 |

The same plan with the default `models.retry` failed 7/7 on the first task, every one on a 429
(`results/limits-default-retry-*.txt`).

`plans/depth.json` (`results/depth-*.json`), `delegate` instruction, maxTasks and maxChildren 16 so only depth varies:

| Config  | Pass | dl-three-packages      | dl-fix-eight-modules  |
| ------- | ---- | ---------------------- | --------------------- |
| depth 1 | 1/2  | pass 157 s $0.024 (3)  | 429 73 s $0.018 (8)   |
| depth 2 | 0/2  | 429 111 s $0.023 (18)  | 429 124 s $0.021 (16) |
| depth 3 | 1/2  | pass 221 s $0.043 (19) | 429 77 s $0.022 (18)  |

Reading: the binding limit on this account is the provider's request rate, not notrecode's caps. Every setting that
puts more turns in flight at once (8–16 tasks per call, deeper nesting) lost more runs to 429s; the research task, where
the model chose only 2–3 children, passed under every task limit. Workflow concurrency 4 was the best workflow setting:
1 and 2 serialise into long runs that hit the rate limit or the 600 s timeout anyway (the workflow starts a coordinator
thread per chunk, so low concurrency means more threads, 20–29), and 8 doubled cost for no time saved. Children counts
above the task count come from retries and re-delegation after a refusal.

## Failures seen

1. **Rate limits (429): 14 of the 19 failures**, on the coordinator's own turn while its children ran. Three more
   (`core-delegate`) ended `failed` before rows carried the reason: unknown, the probe run of the same plan was a 429.
2. **Refused calls**: an 8-task `agent.delegate` refused by `maxChildren` 6; the model recovered by resending 6.
3. **Timeout**: one workflow run (concurrency 2) passed 600 s.
4. **Work dropped between steps**: spec-client's coordinator completed without the README edit its last step owned.
5. **Stuck children: none** once `notre -p` waited for them; before that fix every delegated child was stranded.

## What nudges an orchestrator to delegate

The `nudge` variant appended to the default agent's instructions (`agent-loop.agents: [{ id: "default", instructions }]`):

> Before you start, plan the work as a dependency graph: list the steps, which ones need another step's result, and
> which are independent. When two or more independent steps each need real work (separate files or separate questions),
> hand them to subagents in one agent.delegate call, one self-contained task per step naming the files it owns; when a
> later step needs an earlier step's answer, chain them with workflows.run (find it with tools_search). Do small or
> tightly coupled work yourself: splitting a one-file change costs more than it saves. After delegating, end your turn;
> when the results arrive, check them (run the tests) before you reply.

Effect: **no delegation** (0 subagents in 6 runs, like the stock prompt) and +20 % tokens. The model did plan, and then
declined to split, in its own words: _"The eight modules are independent, so I fixed them in a single batch of edits
myself rather than splitting such one-line changes across subagents."_ A coordinator variant that kept the escape
clause "a single small step you may do yourself" still did not delegate (_"All eight modules were independent one-line
fixes, so I applied them directly"_). Only "do not edit or write files yourself: subagents make every change" made it
delegate — and then it delegated everything, the one-file rename included.

The nudge that works is a role, not advice: a coordinator that cannot edit. That belongs in an orchestrator preset or
role template (its tools leave out `fs.write`, `fs.edit`, `fs.applyPatch`, its brief carries the graph instruction and
a checkable size rule, e.g. "delegate a step when it touches more than one file or needs its own investigation"), used
for work too large for one turn. The default agent was right to keep these tasks.

## Unverified

1. One run per cell: single passes and fails are noisy. The directions held on every run (delegation costs about 10× on
   small tasks; more turns in flight, more 429s); the exact numbers would move.
2. Larger tasks, where one agent's context fills up, are where delegation should pay; none of these is that big.
3. OpenCode Go's actual rate limit (requests per window, per key) is unknown: notrecode only sees the 429.
4. Other models and accounts (Codex, Claude, a paid DeepSeek key with higher limits) were not run; with a higher rate
   limit, maxTasks 16 and depth 3 may behave differently.
