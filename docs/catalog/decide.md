---
readme: plugins/decide/README.md
---

The decision seam: one yes-or-no question against written criteria and the evidence for it, answered with a verdict and
a reason by a separate judgement no working agent can grade itself.

## Use cases

1. **A plan step judged on its proof**: a `Judge` condition asks `decide.ask` with the criteria the step named and the receipt it produced, so a step passes on evidence rather than on the agent's say-so.
2. **Swap in a cheaper judge**: a plugin overrides `decide/judge-turn` with a classifier or a rules engine; every caller keeps the same verdict, reason and refusal tags.
3. **Budget the judgement**: each call reports `costMicros`, so a plan's step budget counts what judging costs, not only what working costs.

## Key settings

1. `decide.model`: the model the default judge uses when the call names none; the cheapest available model otherwise.
2. `decide.maxOutputTokens`: output tokens one verdict may spend (default 1 000), because a verdict is a JSON line.
