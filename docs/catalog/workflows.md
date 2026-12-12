---
readme: plugins/workflows/README.md
---

A workflow is a DAG of steps: each step is a prompt handed to its own subagent, a step starts once every step it dependsOn finished, and a prompt may embed a finished step's answer as `{{steps.<id>.answer}}`. `workflows.run` plans the layers, runs one layer at a time with at most `concurrency` steps in flight, and answers every step's state, thread and answer. A failed step skips its dependents; the steps that do not depend on it keep running.

## Use cases

1. **A pipeline**: `notre workflows run --steps '[{"id":"apples","prompt":"Count the apples"},{"id":"pears","prompt":"Count the pears, given: {{steps.apples.answer}}","dependsOn":["apples"]}]'` hands the first answer to the second step's subagent.
2. **A fan-out with a join**: several independent steps run together (bounded by `--concurrency`), then one step embeds all of their answers.
3. **A partial failure**: one step fails, its dependents report `skipped` with the step that stopped them, and the rest still run — nothing is retried on its own.
4. **A bad plan, refused early**: a cycle, a repeated id or a prompt that reads an answer it does not depend on fails with `WorkflowInvalid` before any subagent starts.

## Key settings

1. `workflows.stepWindowMillis`: how long one step's subagent may run before the workflow reads its state as it stands. Default 1800000 (30 minutes).
