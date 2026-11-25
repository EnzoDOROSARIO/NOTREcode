---
readme: plugins/observability/README.md
---

Usage attribution: every model call records its tokens and cost against the thread, agent, participant and account that made it.

## Use cases

1. **See what a week of agents cost**: `mao usage report` sums tokens and micro-dollars per model, account, thread or agent.
2. **Feed budgets**: the budgets plugin reads these records to refuse a call before it overspends.
