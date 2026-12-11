# How should a page of ~15 AI accounts show their quota windows, and how should the status bar's usage cards open and toggle? (2026-12-11)

The owner found the AI accounts page "weird": a narrow column of tall cards beside the detail (15 accounts were a scroll
and could not be compared), reset times that wrapped or were cut at the card's edge ("Limit reached 1h 53m"), and a
"Renamed to ClaudeWork." notice that replaced the page's subtitle. The status bar's usage cards opened against the chip
row instead of the bar's left end, had one fixed size, and spent a full-width "Enable account" row per card.

## Ask, rephrased (round 1, no picture of ours)

The neutral need is [ai-accounts-page-2026-12-11/ask-need.md](ai-accounts-page-2026-12-11/ask-need.md); the answers are
verbatim beside it.

| Seat | References named | Shape proposed |
| --- | --- | --- |
| Flash (mathias) | Cloudflare resource lists, Datadog Monitors, Linear | full-width table grouped by provider, fixed slots per window (bar, %, countdown), right inspector, toast feedback |
| Sol | CodexBar, Linear, GitHub Actions runners | full-width list grouped by provider in routing order, aligned window columns (`18% left` over `in 1h 53m`), settings on their own view with Back, toast feedback |

Both independently proposed a routing dry-run (which account the next turn would pick and why): deferred
([plans/31](../../plans/31-deferred.md)). The lead chose the shared shape (option A) over keeping DSH's rail with
quota-less rows (option B).

## What was taken

| Element | Best reference | Before | Verdict |
| --- | --- | --- | --- |
| List layout | Linear grouped list, Cloudflare table | 320 px rail of cards beside the detail | copy: the list takes the width, one group per provider |
| Window cells | Datadog status cells, CodexBar | three lines per window inside a card | copy: a column per window, bar over `74%` and the countdown |
| Column alignment | spreadsheet columns | none | adapt: every group lays out the widest group's column count |
| Detail | Linear issue page (Back) | always beside the list | copy: opens in place with Back |
| Feedback | Linear, Superhuman toasts | a line in the header | copy: the page toast and a live region |
| Popover anchor and resize | DSH usage popover | anchored to the chip row, fixed | copy: from the bar's left end, a top-right grip, arrow keys, size kept |
| Toggle per card | integrations lists (Raycast, Linear) | full-width "Enable account" row | adapt: a small switch at the end of the card's header (owner: not DSH's row) |
| Settings tab | DSH's bordered groups | one long sheet, two switches for one write, helper lines | copy: 720 px bordered groups, one routing switch, no helper lines, an ↑↓ stepper |

## Visual council

Pairs (order shuffled; ours was pair1-A, pair2-B, pair3-A): the usage popover against DSH's, the page against DSH's
accounts page (`reference-dashboard-settings.png` from dshfiles), and the opened account's Settings against the same.
Captures at device pixel ratio 2 in [captures/](ai-accounts-page-2026-12-11/captures/); answers verbatim beside.

| Round | Opus | Flash mathias | Flash alex | Sol | Median | Counted |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 7.5 | 9 | (empty answer) | 8.0 | — | no: a seat failed |
| 2 | 8 | 8 | 8.5 | (usage limit until 17:26) | 8 | yes (`council:check`: visual, 3 seats, 2 providers) |

Changed between rounds (Opus r1): a window on two lines in the cards (`36% left · 4d 9h`, then the bar), one "Updated"
in the cards' foot (a card says its own only when its reading lags by more than 5 minutes), no "Limit reached" beside a
column that already says Spent, Settings' Authentication says the sign-in (not the quota), one routing switch, no helper
lines, an ↑↓ priority stepper, a 720 px column of bordered groups. After round 2 (lead): a signed-out card says "Sign in
again" once, a signed-out row says it only at its end, and Limit reached is the same red on every surface.

Gaps left, with the reason:

1. Flash (r1, pair 3) wanted the account rail kept beside the detail: the list-then-detail shape was the lead's choice
   (option A), so the whole list keeps the width.
2. Sol did not score round 2 (its quota ran out); the round counts with three seats over two providers.
3. Phone: captured (`captures/r2-ours-page-phone.png`) but not paired with a reference; DSH has no phone accounts list.
