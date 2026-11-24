---
readme: plugins/delegation/README.md
---

A coordinator agent splits work into tasks, each becomes a child thread with its own agent turn, and the coordinator wakes once with all the results, without polling.

## Use cases

1. **Parallel research**: ask for a comparison of five libraries: the coordinator delegates one per child and writes the summary when all five report.
2. **Fan out a migration**: one child per package, each in its own workspace, results gathered in one report.

## Key settings

1. `delegation.maxChildren`: how many children one coordinator may start at once.
2. `delegation.maxDepth`: how deep delegation may nest (a child delegating again).
