# Plan step › Retry: it reads the plan again, and a failed refresh keeps the plan

The pinned plan chip (`plugins/agent-plan/src/ui/plan.ts`, drawn from `@notrecode/agent-plan/ui/plan`) has one retry
control for two failures, and it sent the same `Clicked` message as the chip itself. `Clicked` toggles the list, so a
retry after a second failed read closed a list that was never opened and read nothing: the chip stayed on "Plan
unavailable — retry" and pressing it did nothing. A failed refresh after a good read kept the plan in the model but drew
no control at all, so a stale plan was silent.

The message is now its own: `Retried` always runs `LoadPlan`, never toggles. The chip's retry sends it, and the plan
branch draws a second `Plan may be out of date — retry` control beside the chip whenever the last read failed, with the
failure in its `title`. `Loaded` still clears the error, so a successful read puts the chip back to the plan alone.

Opening the list still re-reads the plan, closing it still reads nothing, and a thread with no plan still draws only the
one retry. Nothing polls, no timer was added, no new global UI command route exists, and S9's pinned slot placement is
unchanged.

## Proof

`apps/web/test/h3-plan-retry.effect.test.ts` — two cases, no mocks:

1. a second failed read still leaves a retry that reads again: `HtmlScene.make(PlanStepNoDeps, {})`, `LoadPlan` resolved
   with `Failed`, click the retry and see `LoadPlan` pending, resolve it with a second `Failed`, click the retry again
   and see `LoadPlan` pending again;
2. a failed refresh keeps the plan and shows a retry: `LoadPlan` resolved with `Loaded`, click the chip (which re-reads),
   resolve that read with `Failed({ message: 'refused' })`, and the chip still reads `Step 2 of 3 · Fix the bug · 12s`
   while the retry beside it carries `title="refused"`.

`apps/web/test/agent-plan-chip.effect.test.ts` (the seam) stays green, including its case that a failed read is a retry
that says why and reads again, and the case that clicking the chip opens the list and asks the kernel.

Red on the previous revision: the second click left `plan-step/LoadPlan({})` unpending ("is not pending; pending:
nothing") because `Clicked` closed instead of reading, and the failed-refresh case found 0 elements matching
`[data-agent-plan-action="retry"]`. Green after the change (7 tests across the two files).

## Captures

None: this order's precedent is Markdown only, and the behaviour is a message the effect test settles without a browser.
