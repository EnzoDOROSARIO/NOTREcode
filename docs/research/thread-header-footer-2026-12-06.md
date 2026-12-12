# Thread header, meter line and layouts menu (owner round 38, items 5 and 6)

The owner's round 38 (img4–img8): the thread header had too many buttons (Open, ⌄, 2 watching, +2 −0, Own workspace ⌄,
2 to land, default ⌄), the meter line under the composer said "Own workspace thread-118f… 2 ahead…", which nobody needs
there, and the layout chip's menu was "a good idea, badly executed". This note keeps the research, the outside answers
as they came, and what was decided. Recalled, unchecked facts are marked _(recall)_ (golden rule 19).

## 1. How it was asked

1. `ask-rephrased` round 1 (neutral, no default) went to the NOTREcode lead session (`session-bec16f09…`, correlation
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

## 6. Round 44: one home per fact (2026-12-06, after the context column landed)

Main moved on after this note: the context column (Where, Changes, Plan, Checks cards), Replay, the Geist kit and the
phone header fit landed, and the same facts then showed two or three times (main's
`context-column/desktop-01-column.png`): Open in editor, the workspace, "2 to land", Land and the plan step in the header,
the column and the lines round the composer, and the raw `thread-9037b303-…` under the composer and in the column.

| Fact                   | Its one home                                                         | Elsewhere                                                                                         |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Where the thread works | the column's Where card: "postplan own workspace", the path on hover | Copy path on the card; the Changes card and the meter line no longer name it                      |
| Revisions to land      | the column's Changes card ("2 into main", Land)                      | one compact "↑ 2 to land" in the bar only while the card is not on screen (folded, narrow, phone) |
| The plan step          | the column's Plan card                                               | the line above the composer only where the column is not; the phone strip leaves it to that line  |
| Open in editor, ports  | the thread's ⋯ (with Run a script and Replay)                        | the Where card's Open in editor                                                                   |
| The model              | the header chip ("alt +1", models by turn range)                     | the composer's picker                                                                             |
| Cost and time          | the meter line under the composer (Thread statistics, Token usage)   | nowhere                                                                                           |

How: the header's and the dock's slot items read where the column stands as a slot param (`context`: `column`,
`folded`, `strip`), measured from the column's own box (`ContextShown`), and say with `when` where they draw; no item
names another. The phone strip now sticks to the dock's foot, so two Working rows never push it under the card.
`TextKit.folderName` names a folder as a person reads it.

### Visual council on the contact sheets

Sheets: `apps/web/artifacts/r44-header/sheet-*.png` (before on main | after | the owner's reference). Seats through the
CLIs, read-only, answers verbatim below.

The prompt (same each round) described each sheet's goal and asked, per sheet, a score /10 for the after column, what is better, and 1–3 concrete fixes, then an overall score. DeepSeek Flash, MiMo and HY (OpenCode free tier) hit their usage cap and Cursor was signed out, so the third seat in round 3 is GPT-6 Luna through the Copilot CLI (`--model auto`): two OpenAI seats, recorded as such.

| Round | Opus 5.5 | GPT-6.2 Sol   | Third seat        | Median |
| ----- | -------- | ------------- | ----------------- | ------ |
| 1     | 7        | (usage limit) | (DeepSeek capped) | —      |
| 2     | 6.5      | 7.5           | (capped)          | 7      |
| 3     | 7        | 8             | 8 (GPT-6 Luna)    | **8**  |

Fixed between rounds: the Changes card's Workspace row (it repeated Where's Folder) dropped; the Plan card and the narrow pane's strip stop naming the step and "2 to land" twice (`strip: false`, `strip: 'phone'`, and a strip with nothing else to say names its cards); Land is the Changes card's primary action; a model glyph instead of "?" for a thread with no model on record; the model list 320 px wide; "Restore default layout" (JetBrains' words); the captures seed a real turn (the chip reads the model, not "Unknown").

Left on purpose, with the reason: presence avatars and Share's place (another line owns them); the timeline's "Answered on…" line and the "(selected)" divider (the timeline's, not this line's); the turn's own Land card (VISION 5.18, the newest turn's offer); per-bucket costs (§5.1: one total per usage entry); identical layout thumbnails (the fixture's two layouts have the same docks); Revert disabled when unchanged (the page has the saved layout's shape, not the layout; deferred); dark scene captures for the meter popovers (the scene gallery's 1280 captures are dark); the phone strip still covers part of a second Working row while the dock scrolls (it sticks to the dock's foot; more room for it needed a viewport unit the pane-style ratchet refuses).

#### Round 1, Opus 5.5

> **SHOWCASE**
>
> 1. 7/10 — better: the bar is much lighter, and Land/Review/Plan now live only in the column. — fix: the "Unknown ▾" chip needs a real model or presence label. The Workspace row repeats the Folder value, so drop it. The meter line under the composer is missing.
> 2. 7/10 — better: the "2 to land" chip comes back when the column folds, and the narrow strip works. — fix: the narrow pane shows the step twice ("Step 2 of 3 · Fix the bug" and "2 to land · Step 2 of 3"), so keep one. Make the chip open Land. The meter is missing here too.
> 3. 6/10 — better: the model sheet shows turn ranges and has "Change model…", and the layouts menu is cleaner. — fix: the "?" header button is unclear. The "2 to land" strip cuts off the second Working row. The sheet should show the full "scripted/alt", not just "alt".
> 4. 6/10 — better: the meter keeps only turns, steps and tokens, with icons, like dshfiles. — fix: the Token usage popover shows labels but no values, so fill them or hide the empty rows. Put the total in the popover header. Add "Cache hit %" to the meter.
> 5. 8/10 — better: "alt +1" and models by turn range read clearly. — fix: drop "(selected)" from the switch divider. Drop the extra "Answered on mac-1.home…" line. Make the "s" badge readable.
> 6. 8/10 — better: it now matches JetBrains: a check on the active layout, actions named after it ("Rename "Write"…"), and Delete in red. — fix: the two layout thumbnails look the same, so make them distinct or remove them. Add a separator before Delete.
>
> Overall: 7/10.

#### Round 2, Opus 5.5

> 1. 6/10 — better: header now holds only the model chip, diff, Share and overflow; Land, Review and the plan moved into the column; the raw workspace id is gone. — fix: the model chip reads "Unknown", so show the real model or hide the chip. Nobody shows as present in the bar. Make Land the primary button in Changes. "Folder: project own workspace" reads like a raw id, so use the plain folder name.
>
> 2. 6/10 — better: the "2 to land" chip comes back cleanly when the column is folded. — fix: the narrow pane shows "2 to land" twice, in the bar chip and in the strip, so drop one. Add a Land action to the strip. Its row looks like a work item, so make it read as a context line.
>
> 3. 6/10 — better: the model sheet groups models by turn range and adds "Change model…"; the layouts menu is simpler. — fix: the "2 to land" row covers the second Working card. The gear icon in the header has no label. The "s +1" chip is unclear, so show "alt +1".
>
> 4. 5/10 — better: the meter line is just "3 turns · 3 steps · 475 tok", like dshfiles. — fix: the Token usage popover has no values and is cut off at the right edge. Put the total in its header and add cache hit % and cost to the meter.
>
> 5. 8/10 — better: turn ranges, a "Now" badge and "Change model…". — fix: drop "Answered on mac-1.home · scripted/default" because the divider already says it. Delete "(selected)".
>
> 6. 8/10 — better: active layout is checked, actions name the layout, Delete is red. — fix: the two thumbnails look identical. Disable "Revert" when nothing has changed. Shorten "Reset to default arrangement" to "Reset layout".
>
> Overall: 6.5/10

#### Round 2, GPT-6.2 Sol

> 1. 7.5/10 — better: Workspace and landing controls have one home in Context. — fix: Hide “Unknown” until model history exists. Give Land a primary button style.
> 2. 7/10 — better: Folding frees canvas and puts “2 to land” within reach. — fix: On narrow panes, show the count only in the context strip and add the workspace name there.
> 3. 7/10 — better: Model turn ranges and simpler layout rows scan faster. — fix: Keep the second job row fully visible above the context strip. Fit the footer on one line.
> 4. 7.5/10 — better: Turns and tokens get compact controls, and the raw workspace ID is gone. — fix: Raise dark-theme label contrast. Right-align counts and costs. The crop hides both.
> 5. 8/10 — better: “alt +1” and turn ranges show where the model switched. — fix: Trim the 410 px popover to about 300 px. Rename “Now” to “Current.”
> 6. 8/10 — better: The checkmark identifies the active layout, and actions name their target. — fix: Make thumbnails reflect each saved arrangement. Disable Revert when there are no layout edits.
>
> **Overall 7.5/10**

#### Round 3, Opus 5.5

> 1. **7/10.** Better: each fact now lives in one place. The bar is mostly clean, Land is the primary button in the column, and no raw workspace id shows. Fix: the bar has no "who is here" avatars. The line "Answered on mac-1.home · scripted/default" repeats Machine and the model. Folder reads "project own workspace", which looks garbled: use just "project".
> 2. **6/10.** Better: the "2 to land" chip comes back to the bar when the column folds. Fix: "2 to land" appears up to three times (bar chip, inline Land card, column strip): keep one. Make the strip "Where · Changes · Plan" show values, e.g. "mac-1 · 2 to land · Step 2/3".
> 3. **6/10.** Better: the model sheet groups by turn ("Turns 1–2", "Now") and the layouts menu is calmer. Fix: a lone "s" chip in the phone header means nothing; show "alt" or the full model name. The empty composer on the layouts screen lost its "Ask anything" placeholder, which is a regression. The "2 to land" row and the Land card say the same thing.
> 4. **8/10.** Better: the line is now just "3 turns · 3 steps", "475 tok", matching dshfiles. Fix: add "Cache hit 97% · ≈$1,177" inline like the reference. Token usage dropped the per-row $ column; bring it back.
> 5. **7/10.** Better: the "alt +1" chip and the popover that lists models by turn range. Fix: the "S" glyph says nothing. Drop "(selected)" from "→ scripted/alt (selected)". The popover hides a message bubble and an orphaned "Applied" label peeks out.
> 6. **8/10.** Better: a checkmark marks the active layout, actions name it ("Rename 'Write'…"), Delete is red, and it reads like JetBrains. Fix: the boxed layout icons are heavier than the other line icons. The checkmark column wastes width. An empty thread shows an "Unknown ▾" model chip; hide it.
>
> **Overall: 7/10.** The main remaining fault is duplication: "to land" and the model still show in two or three places.

#### Round 3, GPT-6.2 Sol

> 1. 8/10 — better: Context cards clear the header and make Land the primary action. — fix: Give “Own workspace” a labeled row and show watcher avatars beside Share when present.
> 2. 7/10 — better: The folded header keeps landing within reach, and the narrow strip keeps context accessible. — fix: Keep the count in the chip and use “Land into main” inline. Give the strip the desktop context icon.
> 3. 7/10 — better: Turn ranges and a slimmer Layouts menu scan faster. — fix: Hide the “Thread actions” tooltip on touch, restore “Ask anything” in the empty composer, and keep the settings gear on the status row.
> 4. 8/10 — better: Two compact meters replace the workspace ID. — fix: Brighten the dark popover labels and show per-category costs beside token counts where available.
> 5. 9/10 — better: “alt +1” and turn ranges make the model switch legible. — fix: Rename “Now” to “Current” and show identical timestamps once.
> 6. 8/10 — better: The checkmark makes the active layout easy to spot. — fix: Show the saved pane arrangement in each thumbnail and put “Save changes to Write” above Revert when edited.
>
> **Overall 8/10**

#### Round 3, GPT-6 Luna (Copilot CLI)

> 1. **8/10** — better: header facts move into the context column, leaving a calmer bar — fix: add a compact people-here indicator; widen the column slightly so folder details don’t truncate.
> 2. **8/10** — better: the folded bar restores “to land” while the narrow pane keeps context above the composer — fix: shorten “2 revisions to land into main”; tighten the activity stack so it doesn’t crowd the composer.
> 3. **8/10** — better: phone header is cleaner, and both sheets make model/layout choices easier to scan — fix: increase model-row text and tap targets; make the active model unmistakable.
> 4. **7/10** — better: the line is now a useful turns/steps/token meter, without workspace IDs — fix: use light popovers to match the app; add aligned cost figures to token usage.
> 5. **8/10** — better: “alt +1” and turn ranges explain the model switch at a glance — fix: widen the popover for clearer turn-range/time labels; give the active row a stronger selected state.
> 6. **7/10** — better: the layouts menu is simpler and closer to the JetBrains pattern — fix: mark the active layout; right-align shortcut hints.
> 7. **Overall: 8/10** — strong hierarchy and fact placement; popover contrast and a few small-screen details still need polish.
