# PoC: Catch-up — open a thread at its first unread message

Status: **landed**, plugin `catch-up`, **on by default** (it spends nothing; `notre plugins disable catch-up` turns it off).
Proof of concept in round 20, hardened and promoted 2026-12-05.

Borrowed from Discord (the new-messages line and the "Jump to present" bar at the foot), Zulip (where you land: the
first unread message, not the end) and Slack Catch Up (one line of what happened, no reading required).

## What it does

1. A thread that ran while you were away opens **on the "Since you left" line**, not at its end, with 48 px of what you
   read above it.
2. A quiet row sticks to the pane's foot: `Since you left · 3 turns · 2 tool calls · done — <first line of the last
   answer>`. Edited files count in when the turns edited any; the status is `done`, `failed`, `needs you` or `running`
   (from the newest of those turns). No model: it is counted from the messages and `turns.summary`.
3. **Jump to latest** while you read above the end; **New** (J) back to the line once it scrolled away; × hides the row.
4. The row reads the recap again when new messages arrive while the window is visible and focused.
5. `catchUp.recap { threadId, after? }` answers the same counts on every channel: agent tool, MCP, `notre catch-up recap
   <thread>`, palette. Default `after` is the caller's own place (`threads.seen`).

| Desktop, landed on the line                                              | Desktop, after Jump to latest                                            | Phone 390, landed                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| ![](../../apps/web/artifacts/poc-2026-12-05/catch-up/desktop-landed.png) | ![](../../apps/web/artifacts/poc-2026-12-05/catch-up/desktop-latest.png) | ![](../../apps/web/artifacts/poc-2026-12-05/catch-up/phone-landed.png) |

## How it is built

1. **The place already existed.** The threads plugin keeps each reader's place (`threads.seen` / `threads.see`, table
   `thread_seen`, the caller's own, forward only) and the timeline already draws "Since you left". The one core change:
   that line now carries the place it marks (`data-seq`, `Since.seq` in `apps/web/src/web/timeline.ts`), so a plugin
   starts where the line does.
2. `plugins/catch-up`: one query operation (`catchUp.recap`), a pure fold (`src/fold.ts`) and one `thread.body` island
   after the timeline (`src/ui/bar.ts` + `src/ui/landing.ts`). No table, no new setting.
3. The island watches only its own panel's pane (`closest('[data-thread-panel]')`), so two panels on one thread keep
   their own scroll and their own row.

## Proof

1. `plugins/catch-up/test/fold.test.ts` — 3 tests: only messages by others after the place count, turns by step stamp,
   the newest turn's state, first non-empty line of the last answer, empty after the end, no status without the agent
   loop.
2. `apps/web/test/catch-up.system.test.ts` — one dev server + Chromium: three turns run with no page open; the thread
   opens with the line within 120 px of the pane top and not at the end; the row reads `3 turns · 2 tool calls` and the
   last answer; Jump to latest reaches the end; J brings the line back to the top; three more turns, then the phone opens
   on the newer line. 1 passed, ~30 s, run locally once for the screenshots.
3. Gates: `node --run typecheck` ✓, `lint:changed` ✓, `lint:unused` ✓, `lint:cycles` ✓, `regen -- --check` ✓,
   `features:check` ✓, `map --check` ✓, bundle size + budget tests ✓; on cachyos: runtime builtins/runtime/exposure
   groups, conformance builtins + plugin checks, cli w1, web timeline, slot catalog, islands, bundle budgets (14 files,
   95 tests) ✓.

## What worked

1. Reusing `threads.seen` + the existing line: the PoC is one op, one island and a 3-line core seam.
2. `position: sticky; bottom` on an island at the end of the column: pinned at the pane's foot while you read above,
   resting under the newest message at the end. No measuring, no fixed positioning.
3. The fold is pure and cheap (one `messages.list` of up to 500, one `turns.summary`).

## What did not (yet)

1. **Two "to the end" controls.** The core's round back-to-bottom button sits behind the row's right edge
   (desktop-landed shows its rim). If the row stays, one of the two should go.
2. **J is not a typed page command.** `PageCommand.run` is `Operation | OpenPanel | Copy`; nothing reaches one panel's
   island. J is a key the island listens to (only in the panel holding focus, or the first panel when focus is on the
   page). Golden rule 12 gap: see open question 2.
3. **More than 80 new rows**: the timeline windows the oldest rows out and the line with them; the row then stays away
   (`NothingNew`). Not handled.
4. Phone: the row wraps to two lines; "Jump to latest" is long at 390 px.

## Attempts tried and dropped

1. **`threads.readPosition.get/set` stored by the inbox plugin** (the brief's design). Dropped before code: the threads
   plugin already stores exactly that per reader (`threads.seen` / `threads.see`); a second store would break golden rule
   15 (one concern, one system) and drift from the unread counts `threads.facts` reads.
2. **A new "New" divider of the plugin's own.** Dropped: the timeline's "Since you left" line is that divider; drawing a
   second would double it. Added only `data-seq` to the existing one.
3. **The island reading `threads.seen` at mount** to know where to start. Dropped: it races the thread view's own
   `threads.see` report (sent as soon as the page shows the newest message), so the recap could read the place after it
   moved and count nothing.
4. **Passing the first new message's id from the DOM** to the op (`from: messageId`). Dropped for the seq on the line:
   the op needs a seq anyway, and an agent or the CLI knows seqs, not DOM ids.
5. **The row pinned at the pane's top (Discord's top "new messages" bar)** with `position: sticky; top`. Does not work: the
   island renders after the timeline, so sticky-top never lifts it; a fixed bar placed from measured rects (the
   annotations pattern) is more code for the same information. Kept the foot.
6. **Tool calls from `turns.summary` counts.** Dropped: those count by kind (commands, searches, files read/edited), not
   calls; the fold counts `ToolCall` parts instead and takes only edited files and the state from `turns.summary`.
7. **J through a server operation** (the `annotations.reveal` pattern: op → watch → island). Dropped: the watch fans out
   to every panel on the thread, so J in one panel would scroll both (breaks plugin rule 7).
8. **One-line ellipsis for the recap.** At 390 px it cut after "3 turns · 2 t…", hiding the status. Replaced by a
   two-line clamp.
9. **Browser test turns with `demo_write`** parked on an approval; **`tools_search`** failed as a ModelError in a plain
   chat (the tool was not offered). `fs_read` with `--project apps/web --core-tools` runs without approval.

## Unverified

1. Two panels on one thread keeping their own scroll: true by construction (each island reads its own pane), no test
   opens two panels (plugin rule 7 asks for one).
2. The refresh when new messages arrive while visible and focused (`Grew`): not driven by a test.
3. `needs you` and `failed` in the page (unit-tested in the fold only); the agent-loop-off fallback at runtime.
4. A CLI recording of `notre catch-up recap`.

## Open questions

1. Should landing on the line be core behavior of the existing divider (always on), leaving only the recap row as the
   plugin? It is one scroll on open and the line is already core.
2. Golden rule 12: add a page-command run kind that messages one panel's island (`{ _tag: 'Panel', message }`) so J and
   Jump to latest become typed, replayable commands without fanning out to every panel?
3. Merge Jump to latest into the core's round back-to-bottom button, or drop the round button while the row shows?
4. Recap over more than 500 new messages: cap and say "500+", or page?

## Recommendation

**Iterate.** The landing and the row feel right and cost little (no table, no model). Before keeping: make the landing
core behavior of the divider, resolve the duplicate to-the-end control, add the panel-scoped page command seam for J,
and add the two-panel test.

## Decisions (2026-12-05, notrecode lead)

1. DECIDED: landing on the "Since you left" line is the thread view's own behaviour, for every reader, plugin or not
   (Discord, Zulip): the thread scroller lands once per thread after the reader's place is read and keeps the line in
   place while later rows draw, until the reader scrolls, taps or presses a key
   (`apps/web/test/since-line.system.test.ts`). The catch-up plugin keeps the recap row, New (J) and Jump to latest, and
   no longer scrolls on open.
2. DECIDED: the plugin stays off by default.
3. Still open: the duplicate to-the-end control (the timeline's back-to-bottom button and Jump to latest), the
   panel-scoped page command seam for J, and the two-panel test.

## Hardening and verdict (2026-12-05): landed

Each real-world case got a test; five bugs were found and fixed.

| Case                                         | Result                                                                                                                                                                                                                                                                        | Proof                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Happy path (3 turns away)                    | ✓                                                                                                                                                                                                                                                                             | `apps/web/test/catch-up.system.test.ts`                                                  |
| Nothing new: no line, no row, no scroll      | ✓                                                                                                                                                                                                                                                                             | `apps/web/test/catch-up-cases.system.test.ts`                                            |
| A reply arriving while the thread is in view | **bug fixed**: it drew a "Since you left" line (and could move the pane) until the server answered; the place now follows what the page shows                                                                                                                                 | `apps/web/test/thread-view-part.test.ts`, cases test                                     |
| Replies while the tab is hidden              | **bug fixed**: the line came back but the row never did (the landing had settled on "nothing new")                                                                                                                                                                            | cases test                                                                               |
| Hundreds of turns away                       | **two bugs fixed**: the recap stopped at 500 messages (old status and answer); the line was drawn above the oldest of the 80 loaded messages. The recap pages forward (a floor `N+` past 10 000), the open reads older pages until the place is loaded (up to 1 000 messages) | `plugins/catch-up/test/recap.test.ts`, `thread-view-part.test.ts`, cases test (50 turns) |
| Forked or edited after you left              | ✓ the fork has no place: no line, no row                                                                                                                                                                                                                                      | `recap.test.ts`                                                                          |
| Archived / deleted while away                | ✓ archived still answers; purged fails with a hint and the row stays away                                                                                                                                                                                                     | `recap.test.ts`                                                                          |
| Two panels on one thread                     | not reachable: the dock keeps one tab per thread (`instanceKey: 'threadId'`)                                                                                                                                                                                                  | `apps/web/src/web/shell/shell-layout.ts`                                                 |
| Phone                                        | ✓                                                                                                                                                                                                                                                                             | cases test, `phone-long-answer.png`                                                      |
| Reconnect after a server restart             | **bug fixed**: a failed re-read emptied the row; it now keeps what it drew                                                                                                                                                                                                    | `plugins/catch-up/test/bar.effect.test.ts`                                               |
| Focused vs visible-but-unfocused             | the recap re-reads when focused; unfocused it waits for focus; neither draws a line                                                                                                                                                                                           | cases test, `landing.ts`                                                                 |
| Agent running / run failed / needs you       | ✓ status words from the newest turn                                                                                                                                                                                                                                           | `plugins/catch-up/test/fold.test.ts`, `bar.effect.test.ts`                               |
| Very long last answer                        | ✓ first line only, 200 characters, two-line clamp, no sideways overflow at 390 px                                                                                                                                                                                             | cases test                                                                               |
| × persists                                   | **bug fixed**: × lived in the island's Model, so a remount showed the row again; it is remembered per thread and place on this device                                                                                                                                         | `bar.effect.test.ts`                                                                     |

Still open (unchanged): the duplicate to-the-end control and J as a typed panel command.

**Verdict: landed.**
