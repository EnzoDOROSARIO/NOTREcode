---
readme: plugins/ai-accounts/README.md
recordings: plugins/plugin-manager/artifacts/setup-first-run.txt
---

Several AI accounts per provider (Claude, Codex, OpenCode, Copilot subscriptions through their official CLIs, plus API keys), picked per turn, skipping signed-out and exhausted ones.

## Use cases

1. **Use your Claude Max and a work account**: each is a CLI profile; turns rotate or fall back by strategy.
2. **Never hit a quota wall**: an exhausted account cools down and the next one takes the turn.
3. **Mix API keys with subscriptions**: an API-key account sits beside the CLI profiles, and `ai-accounts.strategy` decides how a turn picks among the usable ones.

## Key settings

1. `ai-accounts.strategy`: how a turn picks an account among the usable ones.
