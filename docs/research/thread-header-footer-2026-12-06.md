# Thread header, meter line and layouts menu (owner round 38, items 5 and 6)

The owner's round 38 (img4–img8): the thread header had too many buttons (Open, ⌄, 2 watching, +2 −0, Own workspace ⌄,
2 to land, default ⌄), the meter line under the composer said "Own workspace thread-118f… 2 ahead…", which nobody needs
there, and the layout chip's menu was "a good idea, badly executed". This note keeps the research, the outside answers
as they came, and what was decided. Recalled, unchecked facts are marked _(recall)_ (golden rule 19).

## 1. How it was asked

1. `ask-rephrased` round 1 (neutral, no default) went to the maocode lead session (`session-bec16f09…`, correlation
   `r38-header-footer-layouts`) at 12:13, three questions: the per-conversation top bar, the running totals line, the
   saved layouts menu. This helper runs at subagent depth 1 and cannot start agents, so the two-provider fan-out went
   through the leads. No answer from that session by 13:10.
2. The web-UX lead (`agent-web-ux`) approved a default at 12:46 ("lead-approved, council pending") and ran the header
   council through the CLIs at 12:54 (GPT Sol and DeepSeek Flash; the Opus seat was not free). The owner corrected one
   point at 12:49: the model chip stays in the header.

## 2. References

| Product                               | What it does for this need                                                                                                                                                                                                                                                                                                                                                           | Source                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| VS Code editor title                  | Contributed actions declare a menu group; the `navigation` group draws inline in the title bar, every other group goes into the `…` overflow; past nine navigation items the bar overflows too.                                                                                                                                                                                      | [Contribution points, menus](https://code.visualstudio.com/api/references/contribution-points), [vscode#117259](https://github.com/microsoft/vscode/issues/117259) |
| Google Docs, Figma                    | A facepile of who is here (avatars only, names on hover), then Share as the one primary button at the bar's end _(recall)_.                                                                                                                                                                                                                                                          | _(recall)_                                                                                                                                                         |
| Linear issue header                   | Few icons; everything occasional in `⋯`; subscribers only shown when there are any _(recall, Flash seat)_.                                                                                                                                                                                                                                                                           | [Linear docs](https://linear.app/docs/custom-views)                                                                                                                |
| Codex desktop                         | Open (editor split button), the diff stat, Git actions in the thread's bar _(recall)_; Commit/Push/PR folded under one Git Actions button.                                                                                                                                                                                                                                           | [r/codex](https://www.reddit.com/r/codex/comments/1t4rfhu/commit_button_is_missing/)                                                                               |
| dshfiles composer statistics          | Meter line under the composer: "Own workspace" at the start, then two quiet pills: gauge "298 turns · 5327 steps" opens Thread statistics (LLM time, tool time, avg TTFT, TPS); database "3005M tok · Cache hit 97% · ≈$1,177" opens Token usage (exact total in the title, cache hit, uncached input, cached input, cache write, output, each with its cost). Read from the source. | `~/dev/dshfiles/plugins/@dshfiles/chat/src/native/chat/StatsPills.tsx`, `stat-dialog.module.css` (MIT)                                                             |
| JetBrains Window › Layouts            | Saved layouts listed with the active one checked; Save Current Layout as New, Save Changes, Restore, Rename and Delete name the active layout; Restore Default Layout _(recall)_.                                                                                                                                                                                                    | _(recall)_; [dock-r33-2026-12-06.md](dock-r33-2026-12-06.md)                                                                                                       |
| VS Code profiles switcher, Arc spaces | A checked list, actions after a separator; a mark per space and Ctrl+1…9 _(recall)_.                                                                                                                                                                                                                                                                                                 | _(recall)_                                                                                                                                                         |

dshfiles' measurements, copied: pill 20 px, 8 px inline padding, 14 px icon, tertiary label, hover fill only; popover
width `max-content` between 300 and 440 px (both capped at the viewport minus 24 px), 16 px in, 12 px text, title row
(icon + name left, headline value right) over a 0.5 px rule, a two-column grid (`minmax(76px, auto) 1fr`, gaps 6/16 px)
with quiet terms and right-aligned tabular values; anchored above the composer card, not above the pill, because a
panel over the pill covered the model chip and Send (their "unslop round ten"); a row with nothing measured is left out.

## 3. Outside answers, as they came

### Header council (lead's CLI run, 12:54)

GPT Sol, 8/10: always the title and `…`; Share visible on desktop, in `…` at 390 px. With news: `+124 −32` while there
are reviewable changes (first claim on the phone's one optional slot), avatars or "2 watching" while others are present.
Overflow: Open (editor picker), Run script (picker), rename, pin, archive, copy link, close. Elsewhere: checkout and
commits ahead go to the status bar; Conversation details in a side panel with the plan step and models by turn range;
"Unknown" for a missing model record; Land on the turn card. Rule: each item registers id, destination, condition,
priority, compact label, fallback; route, filter by state, reserve title and `…`, fit by priority at measured widths.
Idea: remember each viewer's last reviewed snapshot, reopen Review on the changes since.

DeepSeek Flash, 8/10: VS Code's title, Linear's header, Figma, Docs. Share always; Land only while commits are pending,
otherwise only in the turn card; the diff badge always; plan step elsewhere; model only with news; watchers only when
someone else is present; checkout/ahead as a branch badge in the overflow; editor and scripts in the overflow. Rule:
`{priority, condition, placement}`, plugins default to the overflow, render by priority, measure with a ResizeObserver,
spill; "news" means changed since last seen, so the bar does not flicker. Idea: one home per item — the turn card is the
truth for Land, the bar's shortcut hides when stale.

### Lead's final rule (12:58), and the owner's correction (12:49)

1. Always: title, Share (into `⋯` on a phone), `⋯`, and the model chip — the owner overrides the council: it stays, compact,
   "+N" and a history list when the thread switched, "Unknown" with no record, read from the thread's history, not the
   composer, so it works on remote and older threads; the list groups models by turn range and offers the picker.
2. With news: the diff (first claim on the phone's slot), watchers (avatars when someone else is present), Land while
   commits are pending.
3. Elsewhere: the plan step and own checkout / N ahead go to the status bar or the context column.
4. Into `⋯`: Open in editor, Run a script, rename/pin/archive/copy link/close.
5. Data: each item = id, placement, condition, priority, compact label, fallback; plugins default to the overflow.

## 4. What was built

| Element                    | Best reference          | Before                                                                          | Now                                                                                                                                                                           |
| -------------------------- | ----------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header placement rule      | VS Code editor title    | a budget of five by order; everything drawn until it ran out                    | `SlotItem.placement` (`bar` / `menu`), the slot's default `menu` for the header (`shell-layout.ts`), pinned items stay; a phone folds the rest                                |
| Open in editor, Run script | VS Code `…`, council    | bar                                                                             | `placement: 'menu'`: the thread's `⋯`, editor picker inside                                                                                                                   |
| Diff stat                  | Codex, council          | bar                                                                             | `bar`, draws nothing at zero; first in a phone's `⋯`                                                                                                                          |
| Land                       | council, dshfiles       | "Own workspace ⌄" + "↑ 2 to land"                                               | only "↑ 2 to land", only while revisions wait; the confirmation names the workspace                                                                                           |
| Own workspace              | dshfiles meter line     | header chip                                                                     | meter line's start, same menu (workspace, distance, VCS graph, Land)                                                                                                          |
| Presence                   | Docs, Figma             | avatars + "2 watching"                                                          | avatars only, first in the end group; label and tooltip name everyone                                                                                                         |
| Share                      | Docs, Figma             | pinned everywhere                                                               | last before `⋯` on a wide page; in `⋯` on a phone                                                                                                                             |
| Model chip                 | owner, Linear picker    | current route, list of routes with "N turns"                                    | current model, "+N" for other models in the history, "Unknown" with no record; list by turn range ("Turns 1–12"), "Change model…" runs the composer's picker                  |
| Meter line figures         | dshfiles                | one plain line "2 turns · 2 steps · 310 tok · Cache hit…"                       | two pills opening Thread statistics and Token usage, an observability island in `thread.composer.meter`                                                                       |
| Layouts menu               | JetBrains, VS Code, Arc | rows with panel counts, a tinted current, an always-open field, unnamed actions | checked rows with a small map of each layout's docks and Ctrl+Alt+N; Save as new / Rename / Revert / Delete naming the shown layout; Reset last; the name form only on demand |

New and changed operations: `usage.thread` returns the four token buckets; `usage.threadTiming` (new, `@ui`) answers
LLM time, tool time (from the run journal), average TTFT and tokens per second, read when the popover opens;
`usage.threadRoutes` adds `turnRanges`; `docklayout.presets.list`/`save` add each layout's `shape`.

## 5. Left, with the reason

1. Per-bucket costs in Token usage (dshfiles shows one per row): a usage entry stores one total cost; splitting it at
   read time from today's price would be wrong for old calls and subscriptions. Needs the split recorded by
   `usage.record`. The popover shows the total as a Cost row.
2. Fit by measured width (ResizeObserver) instead of a count budget, and "news = changed since last seen": both seats
   asked for it; the count budget plus items that draw nothing without news covers today's six items.
3. The plan step to the status bar or a context column (council and lead): the plan chip and the ports chip still lead
   the header on a wide page and fold on a phone.
4. Land hiding once the turn card is the fresher home (Flash's "one home per item"): Land shows while revisions wait.
5. Review remembering each viewer's last reviewed snapshot (Sol's idea).
6. "Change model…" is offered on every thread; a thread with no composer opens a picker that has nothing to switch.
7. The diff stat in the phone header's one free place (council, lead): tried, it cut the title to 144 px at 390 px
   (`top-bar-chips.system.test.ts` asks 200), and the title's room was the owner's earlier call; the diff is first in
   the phone's `⋯` instead.
