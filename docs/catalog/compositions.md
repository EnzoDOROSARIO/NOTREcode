---
readme: plugins/compositions/README.md
recordings: apps/cli/artifacts/compositions-configure.txt, apps/cli/artifacts/compositions-diff.txt, apps/cli/artifacts/compositions-history.txt
---

Configure how operations compose as data: enable, disable or reorder a contribution, change an implementation, set per-operation options, with history, diff, rollback and agent proposals.

## Use cases

1. **Turn off one plugin behavior without forking it**: `operations.configure` disables a single contribution (the compositions plugin stores each change as a version); `notre compositions history` lists the versions and `compositions.rollback` restores one.
2. **Let an agent propose a change**: agents propose compositions; you approve or reject them like a review.
3. **Undo a configuration change that broke a flow**: `notre compositions history` shows the version before it, and rolling back restores the previous composition for every caller at once.
