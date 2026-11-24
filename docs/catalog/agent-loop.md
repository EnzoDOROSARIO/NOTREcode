---
readme: plugins/agent-loop/README.md
screenshots: apps/web/artifacts/desktop-10-steer-queued.png, apps/web/artifacts/desktop-context-01-breakdown.png, apps/web/artifacts/desktop-context-02-plan-mode.png, apps/web/artifacts/phone-context-02-plan-mode.png, apps/web/artifacts/phone-11-steer-applied.png
recordings: apps/cli/artifacts/repl-steer.txt, apps/cli/artifacts/repl-plan.txt
---

The native agent loop: a durable turn that builds the prompt, streams the model, runs tool calls as operations and repeats; steering, plan mode, compaction and context breakdown.

## Use cases

1. **Steer an agent mid-turn**: type while it works; the message is queued and applied at the next step.
2. **Plan before acting**: plan mode makes the agent propose a plan you approve before any edit.
3. **See what fills the context**: the context breakdown shows tokens per instructions, history and tools.

## Key settings

1. `agent-loop.mode`: start turns in build mode or plan mode.
2. `agent-loop.maxSteps`: model calls per run before the loop stops.
