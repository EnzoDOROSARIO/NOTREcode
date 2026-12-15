---
readme: plugins/runs/README.md
screenshots: plugins/runs/artifacts/desktop-03-approval.png, plugins/runs/artifacts/phone-03-approval.png
recordings: plugins/runs/artifacts/runs-replay-session.txt, plugins/runs/artifacts/runs-storage.txt
---

Durable runs: an agent turn or a workflow survives crashes and restarts, waits for approvals, timers and events, and can be paused, cancelled, retried, forked or replayed.

## Use cases

1. **Approve risky steps from your phone**: a run parks on an approval (`runs.approve` / `runs.reject`) and waits as long as it takes; nothing is lost if the laptop sleeps.
2. **Recover after a crash**: at the next boot `runs.recover` resumes every interrupted run from its journal, skipping the steps it already committed.
3. **Replay a run to debug it**: `notre runs replay` re-drives a recorded run against the recorded model answers, so a bug reproduces without spending tokens.
4. **See what the journal costs before it hurts**: `notre runs storage` counts run rows, the settled runs a prune could delete, and the artifacts run records hold; past 10 000 runs or 512 MiB a weekly health report reaches the inbox with the exact prune command.

## Key settings

1. `runs.pollIntervalMillis`: how often a parked run checks for its approval or cancellation; lower is snappier, higher is cheaper on a busy database.
2. `runs.retention`: prune settled runs (`{ olderThanDays, keepLatest }`), unset by default because a run record is evidence; when set, a fiber prunes once a day through `runs.prune`.
3. `runs.storageWarning`: warn in the inbox when the journal passes `maxRuns` or `maxHeldMegabytes`; on by default, one check a day.
4. `runs.records`: store what each step depended on (on by default) so `runs.replay` and `runs.fork` can reproduce it; off stores nothing.
