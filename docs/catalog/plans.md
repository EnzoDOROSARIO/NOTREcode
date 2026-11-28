---
readme: plugins/plans/README.md
---

Plans: an ordered list of steps, each an instruction plus the win condition that proves it done — a recorded check, a
named event, a judgement, or a person saying go — run as one durable `plan.run` that journals every round.

## Use cases

1. **Ship past a gate, not through it**: "fix the duplicate charge, ship it" is four steps (`fix`, `review`, `land`, `prod`); the plan parks on the review step until a person answers, and on `prod` until its health check receipt is green.
2. **Wait for CI without holding the thread**: a step whose work pushes a branch waits on `Event { name: 'plan.ci' }`; a repository webhook signals it, and the plan moves to the next step in a new process if the laptop slept.
3. **Promote the scratch list**: `plans.start { stepsFrom: "todos" }` turns the thread's open todos into one judged step each, with the list the agent already wrote.
4. **See where it stopped**: `plans.get` prints step N of M with each step's condition and state, and `plans.watch` streams the run's own events.

## Key settings

1. `plans.defaultStepRounds`: rounds a step gets when its `loop` names none (default 20, never past 256).
2. `plans.stallRounds`: consecutive rounds a step may produce nothing new before it parks as stalled (default 3).
