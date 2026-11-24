---
readme: plugins/agent-plan/README.md
recordings: apps/cli/artifacts/todos-write.txt, apps/cli/artifacts/todos-get.txt
---

An agent's step-by-step plan per thread: "Step 2 of 3 · Fix the rounding bug · 12s" pinned in the thread header. Off by default.

## Use cases

1. **See where a long turn is**: the header shows the current step and how long each took.
2. **Check the plan from a script**: `mao todos get` prints the plan with done / active / pending steps.

## Key settings

1. `agent-plan.stepTiming`: show how long each step took.
