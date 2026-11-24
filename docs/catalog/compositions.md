---
readme: plugins/compositions/README.md
recordings: apps/cli/artifacts/compositions-configure.txt, apps/cli/artifacts/compositions-diff.txt, apps/cli/artifacts/compositions-history.txt
---

Configure how operations compose as data: enable, disable or reorder a contribution, change an implementation, set per-operation options, with history, diff, rollback and agent proposals.

## Use cases

1. **Turn off one plugin behavior without forking it**: `mao compositions configure` disables a single contribution; rollback restores it.
2. **Let an agent propose a change**: agents propose compositions; you approve or reject them like a review.
