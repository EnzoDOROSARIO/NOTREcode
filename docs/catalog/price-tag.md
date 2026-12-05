---
readme: plugins/price-tag/README.md
---

A price tag on Send. `usage.quote` estimates the next agent turn on a thread before it runs — tokens, cost and the share of the paying account's quota window, as ranges — from what the thread, the model catalog, the account readings and the budgets already recorded. The composer shows it as a quiet chip beside the model (the meter line on a phone); an unknown price reads `?`, never `$0`. When the window would end past 100 % at this pace, or a budget pass its 80 % mark, the chip turns to the warning colour and the thread's first Send asks once. Every figure reads `~`: it is an estimate. Spends no tokens. Off by default: `mao plugins enable price-tag`.

## Use cases

1. **Before a long paste**: the chip moves as the draft grows, so you see a 40k-token prompt cost before sending it.
2. **Near the end of a subscription window**: the share of the account's 5-hour window and where it ends at this pace say whether this turn fits, and Send asks once when the window would run out.
3. **Scripts and agents**: `usage.quote` with `fanout: 3` prices a Best-of ×3 before launching it; it is an exposed tool, so agents and the MCP server reach it too.

## Key settings

1. None. Enable or disable the plugin; prices come from `models.prices`, windows from the AI accounts plugin, limits from `budgets`.
