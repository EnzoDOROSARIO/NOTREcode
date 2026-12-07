# How should a settings change history read, and how should a revert work? 2026-12-07

Owner ask (2026-12-07, r66), after settings started autosaving to the layer that sets the key: "do we have a history of
changes? easy revert would be nice." The decision row is portability R17
([plans/work/portability.md](../../plans/work/portability.md)).

## References

| Product                                                                                             | What it does for this need                                                                                                   | Seen how                                                               |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| VS Code Settings Sync activity ([docs](https://code.visualstudio.com/docs/configure/settings-sync)) | Two lists (remote, local) of sync events, newest first, each with its resource and a relative time; a restore icon per entry | docs screenshot `sync-backup-views.png` (the sheets' reference column) |
| VS Code Timeline ([1.66 notes](https://code.visualstudio.com/updates/v1_66))                        | One file's history, newest first, one line per event with its source and a relative time; filter by source                   | release-notes screenshot `timeline-filter.png`                         |
| Figma version history _(recall)_                                                                    | Restoring an older version adds a new version on top; nothing is rewritten                                                   | recall                                                                 |
| Chrome profiles / settings reset _(recall)_                                                         | No per-setting history: a reset is all-or-nothing, which is what this need avoids                                            | recall                                                                 |

## Element by element

| Element              | Best at it        | maocode before                        | Verdict                                                                                                                                    |
| -------------------- | ----------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Newest first, by day | VS Code Timeline  | none (`config.undo` popped one entry) | copy: day groups (Today, Yesterday, the date), newest first                                                                                |
| Before → after       | none of them      | none                                  | build: the old value struck through on red, the new one on green, "not set" in italics                                                     |
| Layer and profile    | none of them      | the Saving to picker names the layer  | build: a quiet layer label, with the profile name for a profile write                                                                      |
| Who                  | VS Code (machine) | none                                  | adapt: who made it and how (set, unset, reverted, undone, imported) and whether a person or an agent did                                   |
| Restore              | Figma, VS Code    | Undo last                             | copy: Revert per change, as a new change; a reverted row says when; a row whose value moved on shows the value there now instead of Revert |
| Filters              | VS Code Timeline  | none                                  | copy: key text and layer, in the URL                                                                                                       |

## Captures

`apps/web/artifacts/r66-memory/` (from `apps/web/test/config-history.system.test.ts`): `history-*-01-list`,
`history-*-02-reverted`, `history-*-03-filtered` at 1280 and 390, sheets `sheet-history-1280.png` and
`sheet-history-390.png` (main | after | reference).

## Visual council

Seats through the official CLIs, read-only, on the current captures next to VS Code's Settings Sync activity (`b1`) and
Timeline (`b2`): Claude Opus 5.5 on the "Claude A" account, GPT 6.2 Sol (Codex), DeepSeek 4.1 Flash (OpenCode Go,
pixels). Answers verbatim in [config-history-2026-12-07/](config-history-2026-12-07/).

| Seat           | R1  | R2  | R3  | R4  | R5  | R6  | R7    |
| -------------- | --- | --- | --- | --- | --- | --- | ----- |
| Claude A       | 6.5 | 7   | 7   | 6.5 | 8   | 7.5 | 8     |
| GPT Sol        | ¹   | ¹   | ¹   | ¹   | ¹   | 8.4 | 8     |
| DeepSeek Flash | 7   | 8   | 8   | 6   | 7   | 7   | 7.5²  |
| **Median**     | —   | —   | —   | —   | —   | 7.5 | **8** |

¹ The Codex account hit its usage limit until 13:58; Sol joined from round 6. ² Round 7's first Flash call came back empty
and was retried once.

What each round changed: R1 → the server says whether a change can still be reverted and the value there now ("Now 500"
instead of Revert), an actor label, "Reverted <time>", a one-row layer filter, a shorter description. R2 → who on the
meta line, a fixed action column, a tinted selected chip, a ✓ status line. R3 → seconds in times, unbreakable meta
segments. R4 → the layer joins the values line so the key is never cut. R5 → line two never wraps (ellipsis, full value
in the tooltip), the caller's kind always named. R6 → the verb after the key, the layer as quiet text hidden under a layer
filter, focusable cut values, "Reverted <key> to <value> (<layer>)", Clear filters on an empty filter. After R7 the key
line spans the whole row (all three seats' fix 1).

Left on purpose, with the reason:

1. The gap and the Search settings / Modified row above the filter are the shared Settings page header.
2. No confirmation on Revert: a revert is one more change and can itself be reverted (ux-patterns U1).
3. Profile edits made through `profiles.*` are not in the history yet (portability S6, missing).
