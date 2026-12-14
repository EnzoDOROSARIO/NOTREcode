---
readme: plugins/models/README.md
screenshots: apps/web/artifacts/desktop-07-picker.png, apps/web/artifacts/phone-07-picker.png
recordings: plugins/models/artifacts/models-providers.txt
---

Language-model access on Effect AI: providers are plugins (Anthropic, OpenAI, DeepSeek, OpenRouter, OpenCode Go's OpenAI-compatible gateway, any other compatible server), with fallback chains, usage metering and per-account routing.

## Use cases

1. **Fall back when a provider is down**: `models.fallbacks` lists the next model to try on an outage or a rate limit, and the answer that comes back names the model that actually ran.
2. **Pick the right model for the task**: `models.recommend` suggests the cheapest available model, or one for a task and a budget, and `notre models list` shows prices, accounts and vision support.
3. **Pay with a subscription gateway**: an OpenCode Go account is an API-key account for its OpenAI-compatible gateway (`opencode-go/deepseek-v4.1-flash`), so `--model opencode-go/…` works from the CLI, the web dev server and the SDK; the key stays a `secret:ALIAS` reference, never a CLI token.
4. **Use several accounts per provider**: `models.accounts` holds them and `models.account` picks who pays for each call, with the ai-accounts plugin falling back when one runs out of quota.

## Key settings

1. `models.accounts`: provider accounts (`[{ id, provider, apiKey: 'secret:ALIAS', baseUrl? }]`); every `apiKey` is a reference resolved from the environment.
2. `models.fallbacks`: fallback chains, each starting with the model callers ask for; a retryable failure moves to the next entry.
3. `models.attemptsPerModel`: tries per model before falling back (1 falls back on the first retryable failure).
4. `models.prices`: override a provider's default price for a model id, so usage reports keep matching the bill.
5. `models.reasoningEfforts`: a default `reasoningEffort` per model id or provider, used when a request names none (the exact model id wins over the provider, and a request's own effort wins over both).
