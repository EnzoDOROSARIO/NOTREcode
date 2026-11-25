---
readme: plugins/observability/README.md
recordings: apps/cli/artifacts/health-list.txt
---

Background failures that would otherwise only be logged (a trigger that cannot fire, a sync that fails), each with a recovery hint; repeated ones reach the inbox.

## Use cases

1. **Notice a broken background job**: `mao health list` shows what failed while nobody was looking and what to change.
2. **Silence what you already know**: `health.dismiss` clears an entry; it comes back only if the failure happens again.

## Key settings

1. `health.notifyAfter`: how many repeats of the same failure before it is raised to the inbox.
