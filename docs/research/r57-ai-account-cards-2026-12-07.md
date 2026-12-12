# AI account cards after dshfiles (r57, 2026-12-07)

The owner found notrecode's AI account cards worse than dshfiles'. The status bar's account cards were already a port
of dshfiles' `AccountUsageCard`; the AI accounts panel was not: its list card had no quota, and its Usage tab drew one
blue bar of what was _used_, the opposite of the status card.

## References

1. dshfiles `plugins/@dshfiles/ai-accounts`: `usage-overview.tsx` (`AccountUsageCard`), `usage-card-view.tsx`,
   screenshots `status-strip-quota.png`, `claude-extra-usage.png`, `reference-dashboard-usage.png`.
2. The live DSH GUI could not be captured: it answers "dsh web authentication required" to a fresh browser.

## What was taken

| Element                                          | dshfiles                                     | notrecode before                             | Verdict                                            |
| ------------------------------------------------ | -------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| Window row                                       | label, "N% left", bar of what is left, reset | status card: same; panel: "40% used" in blue | copy, one renderer for both (`quota-window.ts`)    |
| Bar tones                                        | green, amber at 15 %, red when spent         | grey, amber, red                             | copy (council rounds 1–2 asked for green)          |
| Last refresh                                     | "Updated just now · <time>" in the card      | status card only                             | copy into the panel's Usage card foot              |
| List card                                        | name, plan, state, quota                     | name, identity, state                        | add plan and every window, a line each             |
| Unknown quota                                    | no bar                                       | no bar (t4)                                  | kept                                               |
| Usage dashboard (charts, tiles, per-model table) | yes                                          | no                                           | skipped: a usage-history feature, not card styling |

## Visual council

Pairs `A | B` per screen, ours shuffled (pair-1 B, pair-2 A, pair-3 B, pair-4 A); answers verbatim in
[r57-cards-council/](r57-cards-council/). Round 1 judged stale captures for pairs 1–4 (the working copy had moved to
another stack) and is not counted for item 1.

| Pair (ours)          | Round 2: Opus / Sol / Flash | Round 3: Opus / Sol / Flash | Round 3 median |
| -------------------- | --------------------------- | --------------------------- | -------------- |
| 1 panel Usage, 1280  | 6 / 7.4 / 7                 | 6 / 7.4 / 7                 | 7              |
| 2 status cards, 1280 | 7 / 7.6 / 8                 | 7.5 / 7.6 / 7.5             | 7.5            |
| 3 panel list, 390    | 6 / 8.1 / 7                 | 7.5 / 8.2 / 6.5             | 7.5            |
| 4 status cards, 390  | 7 / 7.4 / 7                 | 6.5 / 8.0 / 6.5             | 6.5            |

Median of round 3: 7.45, under the bar of 8.

Changed between rounds: green healthy bars, one muted "In use · Working for" line, larger phone type, every window on
the list card, a quieter spent card (border and badge, no fill), window labels capitalised, the Usage card spanning
the pane with its windows side by side, the headline percentages a step larger.

Gaps left, with the reason:

1. Pair 1: every seat wants the reference's usage dashboard (request, token and cost tiles, a chart, per-model and
   per-day tables). That is a usage-history feature over data the accounts plugin does not record per account; it
   needs its own decision.
2. Pair 4: the seats read our phone popover as small. The captures are at device pixel ratio 1 and the reference at 2;
   the phone type is already a step up and the touch targets are 44 px on touch devices.
3. The spent card: Opus asked to drop the pink fill, Sol in round 3 asked for a pale one. It stays border and badge.

Contact sheets: `apps/web/artifacts/r57-cards/{panel,popover}-sheet-{1280,390}.png` (main | after | dshfiles).
