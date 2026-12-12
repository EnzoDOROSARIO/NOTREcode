---
readme: plugins/goals/README.md
screenshots: apps/web/artifacts/goal-banner/desktop-01-paused.png, apps/web/artifacts/goal-banner/desktop-04-complete.png, apps/web/artifacts/goal-banner/phone-01-paused.png, apps/web/artifacts/goal-banner/phone-04-complete.png
recordings: apps/cli/artifacts/goals-session.txt
---

Long-running goals: a thread keeps working in automatic continuation rounds until the goal is complete with evidence, blocked, paused, out of rounds or stalled.

## Use cases

1. **Finish a refactor overnight**: `notre goals create "migrate every test to vitest"` keeps the agent going round after round and stops when it proves completion.
2. **Stop a runaway agent**: stall detection and the round budget pause a goal that stopped making progress, with the reason in the inbox.
3. **Resume tomorrow**: a paused goal keeps its rounds and progress; `goals.resume` picks it up where it stopped.

## Key settings

1. `goals.defaultMaxRounds`: continuation rounds a new goal gets before it stops and asks for more.
2. `goals.stallRounds`: rounds without progress before a goal counts as stalled.
