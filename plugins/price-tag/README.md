# Price tag (proof of concept)

Quotes the next agent turn before it runs. Off by default (`mao plugins enable price-tag`); it spends no tokens and
starts no process: it only reads what other plugins already recorded.

| Operation     | Kind  | What it does                                                                                                                                  |
| ------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `usage.quote` | query | The next turn on a thread as ranges: tokens, cost, the share of the paying account's quota window, budgets after it, and why Send should ask. |

## How the estimate is made

1. Prompt: `agent.context`'s estimate of the next call, plus the draft (`draftChars / 4`).
2. Calls per turn: one up to the thread's recorded calls per turn (`usage.thread`); one to three before any turn.
3. Output per call: the lowest and highest per-hour average of the thread's last 12 recorded hours (`usage.report`);
   200 to 2,000 tokens before any turn.
4. Price: `models.list`, split into cached read, cache write and uncached input by the provider's documented cache
   rule (`src/provider-rules.ts`): warm, cold or unknown from the age of the thread's last call to the model
   (`usage.threadRoutes`); images sized from their stored bytes and priced by the provider's formula; past the
   compaction threshold, a summarizer call first and a cold prompt after it. No price: `costMicros: null`, shown as
   `$?`. Accuracy measured in [docs/research/price-tag-accuracy-2026-12-05.md](../../docs/research/price-tag-accuracy-2026-12-05.md).
5. Quota share: the shortest plan window of the paying account (`models.account`, `accounts.list`), calibrated as
   `usedPercent / tokens recorded on the account since the window opened`. No calibration: `share: null`, shown `?`.
6. Budgets: `budgets.status` for the thread; tokens, cost and quota-percent budgets are measured, calls budgets not.
7. Projects where the window ends at the pace it was used so far, with this turn's high end on top
   (`projectedPercent`), and warns when that passes 100 % or the turn brings a budget to 80 % or more. Every figure on
   the chip reads `~`: it is an estimate.

Every read is by operation id with a local decoder, so any of those plugins off leaves the rest of the quote standing.

## In the web composer

`ui/chip` sits before the model picker in `thread.composer.end`; on a phone, whose row is full, `ui/meter` draws
`Next …` on the meter line instead. Both read again when the thread opens, after every message and when the draft
crosses a 1,000-character step (the row's `draftChars` parameter). A warning emits `IslandEvents.SendCautioned`: the
composer holds the thread's first Send with the reason, the next Send sends, and that thread is not held again on the
page.
