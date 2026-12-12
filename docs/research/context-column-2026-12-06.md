# Context column beside the thread (owner round 39, 2026-12-06)

The owner asked for a context column beside the thread, like t3code's and Claude's right-side cards (round 39, img1:
machine + Open in editor + Setup worktree; branch, Commit, Changes +0 −0; "Lineage · 4 running" subagents with timers).
Round 1 asked GPT Sol and DeepSeek Flash neutrally, with no default (`column-sol.out`, `column-flash.out` in the lead's
brief folder). Round 2 put the lead's default to the same two seats through their official CLIs (Opus was not asked: this
helper is the Opus seat). Their answers are kept verbatim below.

## 1. References

| Product                                     | What it does                                                                                                                                                                    | Seen or recalled               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| t3code (img1)                               | One floating card column right of the thread: machine row with folder, Open in editor, Setup worktree; branch, Commit, Changes; Lineage with one row per subagent and its timer | seen (img1)                    |
| Claude (desktop)                            | Right-side artifact and context cards beside the chat                                                                                                                           | _(recall)_                     |
| GitHub pull request right rail              | Reviewers, assignees, checks box (failures first) beside the discussion                                                                                                         | _(recall)_, both seats round 1 |
| Linear issue panel / Inbox                  | Properties beside activity; the inbox as a triage list of what needs you                                                                                                        | _(recall)_, both seats         |
| VS Code secondary side bar                  | A foldable second column, remembered per window; Source Control's branch, changes and Commit                                                                                    | _(recall)_, Sol round 2        |
| Notion side peek, Google Docs comments rail | A column that never takes the reading measure; anchored entries that jump to their place                                                                                        | _(recall)_, round 1            |
| Zulip, Slack                                | Per-viewer read watermark: what is new since you last looked                                                                                                                    | _(recall)_, round 2            |
| Apple Maps                                  | A phone's compact strip that expands into a scrollable sheet                                                                                                                    | _(recall)_, Sol round 2        |

## 2. Round 2: the default put to the council

The lead's default (prompt in `.tmp/council/r2-prompt.md` of the helper's workspace): cards declared as data by plugins
(title, query, priority, "has content" and "needs you" predicates, island body or generic rendering); shown only with
content; "needs you now" first; a per-viewer "since you last looked" delta; per-card and whole-column fold, remembered;
open by default on wide screens; a phone strip above the composer opening a bottom sheet with tabs; first cards Where,
Changes, Subagents, Plan, Checks; the header's plan step and workspace/ahead move to the column.

### GPT Sol (gpt-6.2-sol, `codex exec -s read-only`), 7.5/10, verbatim

OUGABOUGA

**SHOWCASE**

**7.5/10**

1. ⚠ **High · Vague urgency and jumping cards.** Keep cards in priority order, ties by stable ID. Put attention links above them, blockers first. Each link names the reason and next action. Where needs checkout setup, Changes needs conflict resolution or a manual Land, Subagents need approval or input, Plan needs a decision, and Checks needs a human response to a failed required check on the current revision. Borrow triage from Linear Inbox, plan progress from Things, and revision-bound checks from GitHub PRs.
2. ⚠ **High · Lost checkout context.** Keep the checkout and remote host in the header, with an attention count on the folded toggle. Show the header’s Land shortcut when eligible. Give the column 320 px when the conversation retains 680 px after navigation and gaps. Use a drawer below that. Hide only confirmed empty cards. Borrow Source Control from VS Code and checkout details and lineage from t3code.
3. ⚠ **High · Deltas clear before they’re read.** Freeze the delta when an expanded card summary first becomes visible in the foreground or receives focus. When that view ends, advance that viewer’s thread/card read marker through the displayed snapshot. Later events stay unread. Borrow visibility-based read tracking from Zulip.
4. ⚠ **Medium · Phone tabs make users hunt.** Use one 44 px-high button with the branch and top signal, such as `main · 1 check failed` or `main · 2 agents`. Open a scrollable sheet at the relevant card. Borrow the compact-to-expanded sheet from Apple Maps.
5. ⚠ **Medium · Keyboard access.** Add a VS Code-style **Focus context** palette action. Tab reaches disclosures and commands. Escape dismisses the drawer or sheet and restores focus to the opener.

### DeepSeek Flash (deepseek-v4.1-flash-free, `opencode run`), 7/10, verbatim

OUGABOUGA

**SHOWCASE**

1. ⚠ Delta + hidden cards conflict: "hidden when empty" means a card can vanish before its delta ever reads. Worst bug — needs a persisted watermark per viewer/thread/card server-side.
2. ⚠ Order instability: needs-you + priority reorders live (checks flip pass/fail). Kills muscle memory. Pin order on column open; recompute only on reopen.
3. ⚠ Two identity scopes: fold is per device, delta per viewer. Same card, two memories — users will read the delta as "since I folded".
4. ⚠ Empty cards → column shape churns, and phone strip content becomes unpredictable.
5. ⚠ Plan chip removed but Land shortcut kept: one fact, two homes. Half-measure.

Changes:

1. Width 320 px fixed, min 288, resizable, remembered; t3code is ~300.
2. Order: needs-you band, then declared priority, frozen per session.
3. Needs you = actionable only. Where: never. Changes: land waiting or conflict. Subagents: agent asking (approval/question), not merely running. Plan: blocked. Checks: failing run on latest head.
4. Delta resets on column open, not card open; counts artifacts newer than watermark; zero shows nothing.
5. Phone strip: ≤5 tokens, failures and blocked first, tap → one scrolling card list, not tabs (5 tabs at 390 px is a scroll bar with extra steps).
6. Keys: `ctrl+.` toggle, `j/k` cards, `enter` act, `esc` close. Keep a minimal plan chip in header.

Best per part: t3code (card set), Linear (needs-you triage), Graphite/Vercel (failures-first checks), Slack (per-viewer watermark), Things/Raycast (fold + keyboard).

Score: **7/10** — right model, three state-ownership bugs.

**FEEDBACK NEEDED**

1. Delta scope: per viewer across devices (server), or per device? Pick one before cards ship.

## 3. What was decided

| Question      | Lead default                  | Council                                                                            | Built                                                                                                                                                                                                                            |
| ------------- | ----------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cards as data | plugin declares               | both agree                                                                         | `ContextCard` in `ui.contributions` (query, `has`, `needs` + reason, summary, delta, facts, rows, ≤4 actions, optional island); `ContextCards.view` is the one evaluator; `ui.contextCards` serves it (`notre ui context-cards`) |
| Order         | needs-you first               | Flash: freeze per session; Sol: stable priority, attention links above             | both: an attention list on top (each line names why and jumps to its card), needs-first then rank on open, and the order frozen while the panel stays open                                                                       |
| "Needs you"   | predicate                     | actionable only, never "running"                                                   | Where never; Changes a conflicted revision; Checks a failed newest receipt; Subagents and Plan none yet (no approval/blocked fact in their answers)                                                                              |
| Delta         | per viewer                    | Flash: server watermark; Sol: freeze while visible                                 | the viewer's server-side `threads.seen` `at` (the "Since you left" watermark, one concern one system), captured when the thread opens and kept for the panel's life                                                              |
| Width         | wide screens                  | 320 px; conversation keeps its measure                                             | 320 px column while the pane is ≥ 56rem (896 px), else the strip                                                                                                                                                                 |
| Fold          | per card + column, remembered | agree                                                                              | `page.context.fold` / `page.context.toggle`, kept per browser; the folded column keeps a 40 px toggle with the count of cards that need you (Sol)                                                                                |
| Phone         | strip + sheet with tabs       | both reject tabs: one 44 px line, a scrollable sheet                               | one 44 px line (what needs you, then the next card's line) opening a sheet with every card; Escape and the scrim close it                                                                                                        |
| Header        | plan step and workspace leave | Sol keeps checkout/host in the header (disagrees); Flash keeps a minimal plan chip | the r38 header decision rules: the plan progress chip is off by default (`progressChip`), the workspace and its count live in the Changes card; Land stays in the header while revisions wait (r38)                              |
| Keyboard      | —                             | Flash: Ctrl+. and j/k; Sol: a palette action, Tab, Escape                          | palette "Show or fold the context column", Tab through heads, rows and actions, Escape closes the sheet; no j/k (the page has no card focus model yet)                                                                           |

## 4. Left, with the reason

1. Commit (t3code's row): notrecode has no commit command; jj snapshots on its own. Adding one is a decision of its own.
2. Setup worktree (t3code's row): workspaces are made at thread start (`thread.start` bar); a card action for a thread
   with none needs a `page.*` command that does not exist yet.
3. Subagents and Plan "needs you": neither answer carries an approval or a blocked fact; a child's approval reaches the
   inbox. Adding one to `delegation.activity` is a follow-up.
4. Changes delta: revisions carry no time, so "+2 commits since you looked" cannot be counted without one.
5. Sol's "freeze the delta when it becomes visible, advance the marker after": the watermark is the thread's, shared with
   the "Since you left" line; a per-card marker needs storage of its own.
6. j/k card navigation (Flash): no card focus model in the page; Tab reaches every control.
7. Checks has no page command to run checks again; its card links nothing yet.

## 5. Side by side with img1

Screenshots from `apps/web/test/context-column.system.test.ts` (real dev app, a JJ workspace with two revisions and a
three-step plan): [desktop 1280](../../apps/web/artifacts/context-column/desktop-01-column.png),
[a folded card](../../apps/web/artifacts/context-column/desktop-02-folded-card.png),
[phone strip 390](../../apps/web/artifacts/context-column/phone-01-strip.png),
[phone sheet](../../apps/web/artifacts/context-column/phone-02-sheet.png).

| t3code (img1)                                            | notrecode now                                                                                     | Verdict                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Machine row with a folder icon, Open in editor ⌄         | Where: Machine, Folder (its name), Open in editor (the preferred editor)                          | copied; the editor choice stays in the header's Open ⌄ and the palette          |
| Setup Worktree ⌄                                         | none                                                                                              | left (§4.2)                                                                     |
| main ⌄ / Commit ⌄ / Changes +0 −0                        | Changes: Branch (when one bookmark), Workspace from base, To land, Files; Land, Review, VCS graph | adapted: jj has no commit step; the diff's +/− stays the header's chip          |
| Lineage · 4 running, one row per subagent with its timer | Subagents: "N running", a row per child with a live timer, a press opens it                       | copied (rows and timers proven in the effect test; the fixture has no subagent) |
| one floating card group                                  | one card per plugin, 8 px radius, quiet border, a fold head each                                  | adapted: a card per plugin is what lets any plugin add one                      |
| no plan, no checks                                       | Plan (step N of M, a mark per step), Checks (failures first)                                      | ours, from the lead's default                                                   |

Gaps closed while comparing: a card's line repeated its own facts when open (now only when folded or over rows); the
folder showed a cut absolute path (now its name); the phone strip led with the machine (Where says `strip: false`); a
workspace name made the Changes line unreadable (now "N to land" without a bookmark); the sheet did not take the focus,
so Escape missed it (it does now, and gives the focus back to the strip).
