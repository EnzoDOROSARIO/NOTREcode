# 32 — Plans as steps with win conditions

Status: `DECIDED` 2026-11-28 for the five rows in §1 (the user answered the open decisions of
`.tmp/plans/goals-as-steps.md` (an unversioned working note)). The feature itself is
`◐` in [VISION.md](../VISION.md) §8.7: the data, the operations and the step engine are built (§3.1); the step budget
(B8) and the web/TUI surfaces stay open.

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

| Item                                                                        | Status    | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One loop policy shared by `goals` and `plans` as _code_, not as a migration | CANDIDATE | Decision 2 rules out folding `goals` into a one-step plan. Sharing the round/stall/budget policy internally remains a later refactor, not a product move.                                                                                                                                                                                                                                                                                                           |
| The plan editor (write, reorder and preview steps in the UI)                | OPEN      | The CLI and the agent tools are the v1 surface; a step that has started cannot be edited (replay would need mutable input), so the editor is a new-plan surface.                                                                                                                                                                                                                                                                                                    |
| `mao plans show` in the web thread header and the TUI status line           | OPEN      | `plans.get` already projects what both need; the surfaces are chunk B/C work, not data.                                                                                                                                                                                                                                                                                                                                                                             |
| Folding `goals.*` into `plans.*` in the CLI                                 | REJECTED  | Decision 2: two products, two commands.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Who may `plans.extend` a step a person rejected                             | OPEN      | The `plans.extend` description says an agent may only continue a step it stalled or ran out of rounds on, and a person may continue any park; the implementation lets any caller signal `plan.extend`. The engine now parks a rejection too, so the gap is: an agent can ask the same person again without their word. Decide whether the runner refuses a non-person extend under a `rejected` park (one journaled reason away) or the description drops the rule. |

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

1. Chunk B **landed** (§3.1): the step runner (`checks.run` + `checks.done`, `awaitEvent` with one trigger per wait,
   `decide.ask` for `Judge`, `awaitApproval` with `mode: 'return'` so a rejection parks instead of failing), the stall
   fingerprint, the round cap with its `plan.extend` wait, `onFail` repair rounds and `step.rollback` as the round's
   saga step. `acceptance/test/14-plan-steps.test.ts` is live (five cases, scratch home, scripted model). The step
   budget is the one row left (`◐`, B8).
2. Chunk C already landed the records around it: the three example plans under `examples/plans/`, the catalog page, the
   `VISION.md` §7.12 and §8.7 lines, and one adopt row in [15-inspiration.md](15-inspiration.md).
3. `runs.retention` can prune a settled plan run, and a plan is evidence: leave retention off for `plan.run`, or prune by
   kind.

### 3.1 Chunk B: the gap, and the progress through it

What chunk B promised (§3.1 above), what chunk A/C left behind, and what this chunk adds. Paths are from the repo root.

| #   | Promised                                        | What exists before chunk B                                                                                                                     | Gap                                                                                                                      | Status |
| --- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------ |
| B1  | A plan runs its steps in order                  | `plugins/plans/src/run-kind.ts` journals one activity per step and completes: no round, no condition, nothing can park                         | `step-runner.ts`: one round at a time, each round its own activity, the plan passing only through its conditions         | `✓`    |
| B2  | `Checks` = `checks.run` then `checks.done`      | `checks.*` exists (`plugins/project-checks/src/contracts.ts`); no plan ever calls it, `PlanStepView.receiptId` is always `null`                | `conditions.ts`: run the declared checks, then `checks.done`, read `status`, journal the receipt id                      | `✓`    |
| B3  | `Judge` = `decide.ask`                          | `decide.ask` exists (`plugins/decide/src/contracts.ts`); nothing calls it from a plan                                                          | the judge turn with the round's evidence as `evidence`, `criteria` as the step's criterion                               | `✓`    |
| B4  | `Event` = `awaitEvent`, one trigger per wait    | `awaitEvent` exists (`plugins/runs/src/waits.ts`), the condition's `where` and `timeoutHours` are stored but nothing matches or times them out | one wait per delivery, `where` matched with the trigger's own `Template.matchesAll`, `timeoutHours` as the wait deadline | `✓`    |
| B5  | `Approval` = `awaitApproval` with `return`      | the gate and its approvers are checked by `plans.approve`/`plans.reject`, but no run ever parks on a person                                    | the step parks on `plan.<planId>.<stepKey>`; a rejection journals `rejected` and parks instead of failing                | `✓`    |
| B6  | Stall fingerprint, round cap, `plan.extend`     | `loop` (rounds, stall, timeout, cost) is stored and never read; `plans.extend` has a wait to signal and no waiter                              | rounds counted per step, the stall fingerprint stopping a step that repeats, the cap parking on `plan.extend`            | `✓`    |
| B7  | `onFail` repair rounds                          | stored, never read                                                                                                                             | a failed condition's next round uses `onFail.repair` instead of `do`                                                     | `✓`    |
| B8  | The step budget                                 | `plan.budgetMicros` and `loop.maxCostMicros` are stored and never enforced                                                                     | `budgets.set` for the plan's run at `plans.start`; the step's own spend counted per round                                | `◐`    |
| B9  | Acceptance 14                                   | `acceptance/test/14-plan-steps.test.ts` was `describe.skip`                                                                                    | its five cases prove the engine end to end on a scratch home, no tokens                                                  | `✓`    |
| B10 | A step says what it changes, and what undoes it | `Step` has `do`, `run`, `condition`, `after`; no rollback, though the runs engine already has sagas (`activity({ compensate })`)               | `step.rollback`: `Undo` actions registered as the round's compensation, or `None` with the reason it has none            | `✓`    |

Resume here: B8 is the only row left (`◐`). `budgetMicros` sets one `budgets.set` row scoped to the plan's run, so a
guard refuses an overspending call inside a step; what is missing is a _per-step_ `loop.maxCostMicros` accumulator, which
needs the cost a round spent reported back by `agent.run` (today only `decide.ask` reports `costMicros`). Pick it up
with the budget work in [plans/17 §BU](17-verification-debt.md#bu--budgets), not by guessing a cost in the step runner.

## 4. Evidence

| Claim                                                            | Proof                                                                                                    |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A plan runs as one durable run and projects onto its steps       | `plugins/plans/test/plans.test.ts` — "runs a plan as one durable run…"                                   |
| A gate without a reason is refused, with the reasons it may name | `plugins/plans/test/plans.test.ts` — "refuses an Approval step that names no reason…"                    |
| The owner and the named participants approve, nobody else        | `plugins/plans/test/plans.test.ts` — "refuses an agent, a stranger and whoever did the work"             |
| A device granted `runs.start` cannot start the plan kind         | `plugins/plans/test/plans.test.ts` — "refuses a caller granted runs.start but not plans.start…"          |
| The scratch list promotes into judged steps                      | `plugins/plans/test/plans.test.ts` — "promotes the thread’s open todos into one judged step each"        |
| A step takes a round, then its condition decides it              | `plugins/plans/test/plans.test.ts` — "runs a plan as one durable run: each step parks…"                  |
| A `Checks` step completes on the receipt it ran, and names it    | `plugins/plans/test/step-runner.test.ts` — "a Checks step runs the declared checks…"                     |
| A condition this installation cannot run parks, never fails      | `plugins/plans/test/step-runner.test.ts` — "a condition this installation cannot run parks…"             |
| A cancelled plan undoes a step that declared `rollback: Undo`    | `plugins/plans/test/step-runner.test.ts` — "a cancelled plan undoes the steps that declared a rollback…" |
| The engine end to end on a real installation, no tokens          | `acceptance/test/14-plan-steps.test.ts` — five cases on scratch homes with the scripted model            |
| A rambling judge is never a pass                                 | `plugins/decide/test/decide.test.ts` — "refuses prose instead of a verdict…"                             |
| A plugin can replace the judge by contribution                   | `plugins/decide/test/decide.test.ts` — "a plugin replaces the judge by overriding decide/judge-turn…"    |
