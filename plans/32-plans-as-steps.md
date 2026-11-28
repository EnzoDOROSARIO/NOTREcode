# 32 — Plans as steps with win conditions

Status: `DECIDED` 2026-11-28 for the five rows in §1 (the user answered the open decisions of
[`.tmp/plans/goals-as-steps.md`](../../maocode-threads/thread-410c9f/.tmp/plans/goals-as-steps.md)). The feature itself is
`◐` in [VISION.md](../VISION.md) §8.7: the data and the operations are built, the engine that runs a step's rounds is
chunk B.

A goal is a loop whose stop rule is prose; a plan is the same loop with a condition per step and a position in a
sequence. What a plan adds is only that: a step says what proves it done (a recorded check, a named event, a judge, or a
person saying go), the thread stops there until that holds, and the proof stays with the step. `todos` stays the cheap
scratch list — a display of intent, written many times per turn — and a plan is a commitment with journaled evidence.
Status tags follow [README.md](README.md#status-legend).

## 1. Decisions (the user's answers, 2026-11-28)

| #   | Item                                                                                        | Status  | Why it is the answer                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | A human gate is its own step, and an `Approval` step MUST name a `reason` from a fixed list | DECIDED | Human gates are rare by design. The list is `destructive`, `production`, `money`, `secrets`, `permissions`, `requested-by-user`: a person is asked for an action the agent must not take alone. A plan an agent drafts with an `Approval` step that names no reason is refused with the list as its hint, and every tool description says so and tells the agent to decide on its own otherwise. |
| 2   | `goals` stays its own plugin; a profile chooses `goals` or `plans`                          | DECIDED | No alias over a one-step plan and no freeze of `goals`. The two share the loop policy, not the product: a goal is "keep going until the objective holds", a plan is "these steps, in this order, each with its proof". A profile that enables both works; neither rewrites the other's rows.                                                                                                     |
| 3   | `plans.start` accepts `stepsFrom: 'todos'` in v1                                            | DECIDED | The cheap promotion path: the list the agent already wrote becomes one judged step per open item, and a completed item is left out. Without it the first thing a user does with a plan is retype their todo list.                                                                                                                                                                                |
| 4   | Approvers are the plan's owner plus the participants the step names in `by`                 | DECIDED | The agent or run that did the step's work can never approve it, and no agent, bot or service can approve anything: the point of a gate is a human answer, not a second signature from the same actor. Self-review is prevented by the same rule.                                                                                                                                                 |
| 5   | A `Judge` condition goes through `decide.ask({ question, criteria, evidence })`             | DECIDED | A pluggable decision operation: `{ verdict: 'pass' \| 'fail', reason }`, defined in the same chunk as the plan data. The default implementation is a separate model turn that reads only what the caller passes (no thread, no workspace, no tools); a classifier adapter such as `@dshfiles/jev` replaces it later by contributing an `impl` that overrides `decide/judge-turn`.                |

Rows that stay open or candidate:

| Item                                                                        | Status    | Why                                                                                                                                                              |
| --------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One loop policy shared by `goals` and `plans` as _code_, not as a migration | CANDIDATE | Decision 2 rules out folding `goals` into a one-step plan. Sharing the round/stall/budget policy internally remains a later refactor, not a product move.        |
| The plan editor (write, reorder and preview steps in the UI)                | OPEN      | The CLI and the agent tools are the v1 surface; a step that has started cannot be edited (replay would need mutable input), so the editor is a new-plan surface. |
| `mao plans show` in the web thread header and the TUI status line           | OPEN      | `plans.get` already projects what both need; the surfaces are chunk B/C work, not data.                                                                          |
| Folding `goals.*` into `plans.*` in the CLI                                 | REJECTED  | Decision 2: two products, two commands.                                                                                                                          |

## 2. What chunk A ships

1. `plugins/plans`: `plans.start|get|list|pause|resume|cancel|extend|approve|reject|watch` on the kernel contracts, one
   `plans` row per plan (the run stays the state machine, the row only says which run is a thread's plan), and
   `run-kind.ts` journaling one activity per step so the projection, the refusals and `runs.kinds` are real before the
   engine lands.
2. `plugins/decide`: the decision seam of row 5 with its default judge turn, its refusals (`DecideNotConfigured`,
   `DecideRefused` for an empty, unreadable or unknown verdict) and an `Internal` exposure, so no agent gets a judge
   tool of its own.
3. Both as runtime builtins, on by default, `plans` requiring `decide`: nothing is read and nothing spends until
   `plans.start` or `decide.ask` is called.
4. Refusal tests: a gate without a reason, a repeated step key, a step that does nothing, an agent or a stranger
   approving, a shortened plan id, and a caller granted `runs.start` but not `plans.start`.

## 3. What remains

1. Chunk B: the step runner (`checks.run` + `checks.done`, `awaitEvent` with one trigger per wait, `decide.ask` for
   `Judge`, `awaitApproval` with `mode: 'return'` so a rejection parks instead of failing), the stall fingerprint, the
   round cap with its `plan.extend` wait, `onFail` repair rounds and the step budget. `acceptance/test/14-plan-steps.test.ts`
   drops its `.skip` when that lands.
2. Chunk C already landed the records around it: the three example plans under `examples/plans/`, the catalog page, the
   `VISION.md` §7.12 and §8.7 lines, and one adopt row in [15-inspiration.md](15-inspiration.md).
3. `runs.retention` can prune a settled plan run, and a plan is evidence: leave retention off for `plan.run`, or prune by
   kind.

## 4. Evidence

| Claim                                                            | Proof                                                                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A plan runs as one durable run and projects onto its steps       | `plugins/plans/test/plans.test.ts` — "runs a plan as one durable run…"                                |
| A gate without a reason is refused, with the reasons it may name | `plugins/plans/test/plans.test.ts` — "refuses an Approval step that names no reason…"                 |
| The owner and the named participants approve, nobody else        | `plugins/plans/test/plans.test.ts` — "refuses an agent, a stranger and whoever did the work"          |
| A device granted `runs.start` cannot start the plan kind         | `plugins/plans/test/plans.test.ts` — "refuses a caller granted runs.start but not plans.start…"       |
| The scratch list promotes into judged steps                      | `plugins/plans/test/plans.test.ts` — "promotes the thread’s open todos into one judged step each"     |
| A rambling judge is never a pass                                 | `plugins/decide/test/decide.test.ts` — "refuses prose instead of a verdict…"                          |
| A plugin can replace the judge by contribution                   | `plugins/decide/test/decide.test.ts` — "a plugin replaces the judge by overriding decide/judge-turn…" |
