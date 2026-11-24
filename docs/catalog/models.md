---
readme: plugins/models/README.md
screenshots: apps/web/artifacts/desktop-07-picker.png, apps/web/artifacts/phone-07-picker.png
---

Language-model access on Effect AI: providers are plugins, with fallback chains, usage metering and per-account routing.

## Use cases

1. **Fall back when a provider is down**: `models.fallbacks` lists the next model to try on an outage or rate limit.
2. **Pick the right model for the task**: `models.recommend` suggests one for a task and a budget.

## Key settings

1. `models.attemptsPerModel`: how many times one model is retried before falling back to the next.
