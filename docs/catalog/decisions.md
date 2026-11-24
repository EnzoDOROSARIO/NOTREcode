---
readme: plugins/observability/README.md
---

Guard-verdict history: the last calls a guard refused (approvals, policies, budgets, permissions), with the reason, so a "why was this blocked?" has an answer.

## Use cases

1. **Explain a refusal**: `mao ops run decisions.recent` lists the latest refusals with the guard and the reason it gave.
2. **Audit admissions too**: set `decisions.allowed` to sample allowed calls next to the refusals while you tune a policy.

## Key settings

1. `decisions.allowed`: also record allowed verdicts; off by default because every guarded call would write a row.
