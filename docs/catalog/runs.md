---
readme: plugins/runs/README.md
screenshots: apps/web/artifacts/desktop-03-approval.png, apps/web/artifacts/phone-03-approval.png
recordings: apps/cli/artifacts/runs-replay-session.txt
---

Durable runs: an agent turn or a workflow survives crashes and restarts, waits for approvals and timers, and can be paused, cancelled, retried or replayed.

## Use cases

1. **Approve risky steps from your phone**: a run parks on an approval (`runs.approve` / `runs.reject`) and waits as long as it takes; nothing is lost if the laptop sleeps.
2. **Recover after a crash**: at the next boot `runs.recover` resumes every interrupted run from its journal, skipping the steps it already committed.
3. **Replay a run to debug it**: `mao runs replay` re-drives a recorded run against the recorded model answers, so a bug reproduces without spending tokens.

## Key settings

1. `runs.pollIntervalMillis`: how often a parked run checks for its approval or cancellation; lower is snappier, higher is cheaper on a busy database.
