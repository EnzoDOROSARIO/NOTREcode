# What changed in the workstream, by whom, and how to undo it

Owner, 2026-12-11 night: "I still don't see any changes to the workstream; did you not update anything? Do we have a
workstream history? We probably should." Method: `ask-rephrased` (neutral description, 2 DeepSeek Flash seats, answers
verbatim in the appendix) and `replicate-best` (Linear, GitHub Projects, Notion, Jira). Not built: a pick and a sliced
plan.

## 1. Why the owner saw nothing (checked on 2026-12-12 00:20, read-only)

1. **The ledger was not updated.** `plans/work/open-work-2026-12-07.md` (the plan the board's 182 ledger rows come
   from) was last refreshed at 2026-12-11 02:30. A day of landings (Claude runtime S1–S12, composer, model picker, PRs
   #6–#10, the Workstreams panel's own fixes) still read as IN FLIGHT. Fixed by `l-w6-workstream` (`7880eb473285`,
   queued): 25 rows LANDED with `Work-Done:` trailers, 18 new rows for what is still open.
2. **The board reads the owner's checkout, not main.** `workstream.board` reads the working-copy files of each project
   root (`WorkstreamRepo.workingFiles`, `plugins/workstream/src/plugin.ts`). The live :7340 server's root is
   `~/dev/maocode`, whose `@` is an empty `wip` on top of a day-old revision (`8a6ee224`, 2026-12-11), so even what
   landed on main does not show until that checkout moves. Evidence: `notre workstream board --json` →
   `projects[0].root = /Users/astahmer/dev/notrecode`, and that checkout's `open-work-2026-12-07.md` has 612 lines against
   639 on `main@origin` `caf01a85`.
3. **There is no history to show.** Each item's sheet has an Activity section (`plugins/workstream/src/ui/work.ts`
   around line 2650), but it lists only the threads linked to the item and the commits whose trailers name it. Edits to
   the work files themselves (a row added, re-worded, moved from IN FLIGHT to LANDED, dropped, reopened) leave no
   trace in the panel or in any operation: `workstream.recap` compares two tips' trailer state, and the file history
   lives only in `jj log plans/work/…`. Nothing says who made a change, and nothing restores an earlier line.

## 2. References

| Product                  | What it does for this need                                                                                                                                                                                                                                                                                                    | Source                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linear issue Activity    | One feed under each issue, newest at the bottom: actor, verb, field, old → new ("moved from In Progress to Done"), relative time, comments in the same stream. Property edits in an issue's first 3 minutes count as its creation and are not logged. Assignment and delegation changes, with who made them, are in the feed. | [Linear docs: Issues](https://linear.app/docs/creating-issues), [Assign and delegate](https://linear.app/docs/assigning-issues), [Storylane tutorial](https://www.storylane.io/tutorials/how-to-use-issue-history-in-linear) |
| GitHub Projects activity | A board-wide Activity view: what moved, was added or archived since you last looked, by whom. Field changes appear on the item timeline, but there is no complete API for every custom-field transition.                                                                                                                      | [GitHub blog: Activity view](https://github.blog/news-insights/see-your-project-s-history-with-the-activity-view/), [community #196958](https://github.com/orgs/community/discussions/196958)                                |
| Notion page history      | A version list (time, author), the selected version rendered next to the current one, and an explicit Restore that makes it the current version. Older versions stay.                                                                                                                                                         | [Notion help: delete and restore](https://www.notion.com/help/duplicate-delete-and-restore-content), [super.so guide](https://super.so/blog/how-to-check-notion-page-history-and-restore-versions)                           |
| Jira History tab         | One row per field change: field, old value, new value, author, time; stored as an old/new string pair, so a renamed or deleted status still reads correctly.                                                                                                                                                                  | [Atlassian: change history](https://developer.atlassian.com/server/jira/platform/database-change-history/), [tutorialspoint](https://www.tutorialspoint.com/jira/jira_view_change_history.htm)                               |

Measurements (row height, type sizes) were not taken: no screenshot of these screens was captured in this pass
_(recall)_. Capture them before building H2/H3 (§5 of `replicate-best`).

## 3. Element → best → notrecode today → verdict

| Element                                                 | Best                                                           | notrecode today                                                                   | Verdict                                                                                                                                                                                                                                         |
| ------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-item feed of field changes (actor, old → new, time) | Linear (compact rows), Jira (field/old/new)                    | Activity lists linked threads and trailer commits only                            | **Copy Linear's row and Jira's old → new**, in the existing Activity section                                                                                                                                                                    |
| Board-wide "since you last looked"                      | GitHub Projects activity; seat 2's unacknowledged-change queue | Nothing; the panel has no notion of last seen                                     | **Adapt**: a per-person cursor (last seen trunk commit), a count line ("4 landed · 3 added · 1 reworded · 1 dropped since Thu 02:30") that opens the grouped feed                                                                               |
| Who made a change                                       | Linear, Jira (account)                                         | Commits carry no agent handle (AGENTS.md rule), so the author is often the lander | **Adapt**: the actor is the landing record's thread and agent (integration queue / landq line → workspace → thread); else the commit author; else "unknown" (golden rule 19). Seats' `Actor:` trailer is rejected: commits must not name agents |
| See an old version                                      | Notion version list                                            | `jj file show -r <rev>` by hand                                                   | **Copy**: "as of <commit>" on one item, rendered by the same row component                                                                                                                                                                      |
| Restore                                                 | Notion Restore, GitHub revert-as-new-commit                    | None                                                                              | **Copy**: an explicit restore that writes the old line as a new revision; without `confirm` it returns the preview diff (golden rule 17), seat 1's idea                                                                                         |
| Same data for agents                                    | GitHub API, both seats                                         | `workstream.recap` (trailers only)                                                | **Build**: one `workstream.history` operation behind panel, CLI, MCP and agent tool (golden rule 3)                                                                                                                                             |
| Noise rules                                             | Linear's 3-minute creation window                              | n/a                                                                               | **Copy**: edits inside the revision that adds an item count as its creation; a reflow with no field change is no event                                                                                                                          |
| Second database of record                               | —                                                              | Markdown is the source of truth (WH28)                                            | **Skip**: events are a rebuildable projection keyed by commit id; the cache is never authoritative                                                                                                                                              |

## 4. Pick

Derive item events from the history of the work files on trunk, attribute them through the landing record, show them
Linear-style in each item's Activity and GitHub-Projects-style as a "since you last looked" line on the board, and
restore Notion-style as a new revision. One operation serves every channel. Both seats proposed this shape
independently (appendix); the only change from their answers is attribution without an `Actor:` trailer.

Event kinds: `added`, `state` (old → new), `reworded` (word diff), `evidence` (commit ids added), `checked`,
`moved` (file or section), `dropped` (line removed: a tombstone, WH9), `reopened` (LANDED/DONE → an open state),
`restored`. Each event: item id, kind, before, after, commit id, time, actor (thread, agent, person or `unknown`), the
revision's first line as the reason.

## 5. Sliced plan (each slice ≤ 1 day, failing test first, lands alone)

| Slice | What                                                                                                                                                                                | Files                                                                     | Failing-first test                                                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| H0    | The board says when it reads a checkout behind main: "this checkout is N revisions behind main" with the command that updates it; `workstream.board` returns `behind` per project   | `plugins/workstream/src/repo.ts`, `plugin.ts`, `ui/work.ts`               | `plugin.test.ts`: a project whose `@` sits 2 revisions behind `trunk()` reports `behind: 2` (red: no field)                                      |
| H1    | `workstream.history` query `{ item?, since?, until?, root? }`: events from consecutive trunk revisions touching work files, parsed by `^id`, cached by commit id                    | new `src/history.ts`, `contracts.ts`, `repo.ts`                           | `history.test.ts` on a three-revision repo: add, move IN FLIGHT → LANDED, reword, drop produce four events with before/after (red: no operation) |
| H2    | Actor: landing record → thread → agent, else commit author, else `unknown`                                                                                                          | `src/history.ts`, the integration-queue read                              | an event of a revision landed from a thread names that thread; one with no record reads `unknown`                                                |
| H3    | Item sheet Activity merges edit events with threads and commits, Linear rows, old → new, word diff folded                                                                           | `ui/work.ts`                                                              | `work-ui.effect.test.ts`: an item moved twice shows two state rows in time order; captures 1280 and 390                                          |
| H4    | Board "since you last looked": per-person cursor (last seen trunk commit) in the workstream store, count line, grouped feed with kind and actor filters, `since` in the URL state   | `store.ts` (migration), `ui/work.ts`, `apps/web/src/web/url-state.ts` use | two panels keep their own filters; a cursor moves only on an explicit "mark seen"                                                                |
| H5    | `workstream.restore { item, at, confirm }`: without `confirm`, the diff it would write; with it, a new revision in a workspace that writes the old line back and a `restored` event | `plugin.ts`, `contracts.ts`                                               | no `confirm` changes no file; with it the work file at `@` holds the old line and history shows `restored`                                       |
| H6    | `notre workstream history --since <rev                                                                                                                                              | time>` and the recap skill read H1                                        | generated CLI, `.agents/skills/work-recap`                                                                                                       | `obvious:check` row; recorded CLI output |

Visual council (`replicate-best` §5) gates H3 and H4 before they land. Open for the owner: whether the cursor is per
person or per device, and whether H0 should instead make the board read `trunk()` by default (the working copy shows a
helper's unlanded edits; trunk shows only landed truth).

## 6. Built (2026-12-12)

1. **Recorded changes.** Each workstream mutation (link, unlink, asks capture, close, decide, merge) appends one row per
   changed field after its write succeeded: item, field, old and new, operation, participant (kind, id, whom it acts
   for), channel and thread. A preview, a refusal or a no-op appends nothing.
2. **`workstream.history`** (CLI `notre workstream history --item --actor --since`, MCP, agent tool, palette) merges those
   rows with the changes the trunk commits touching the work files show (created, removed, file, status, text, done,
   and an ask's fields), read from one batched `jj log --git` over at most 200 commits and kept by commit id. Measured on
   main (2026-12-12, M4 at load 15): 476 commits touched `plans/` in one week; 200 commits' diffs read in 6.7 s wall,
   1.1 s CPU, once per server. Commit rows carry `source: commit`, the commit and its author; the plan's H2
   (attribution through the landing record) is not built, so the author is often the lander.
3. **Activity** in the item sheet: one timeline newest first of the recorded and committed changes, the linked threads
   (a link row opens its thread) and the trailer commits. Row: event glyph on a connector (GitHub), actor in `fg`,
   verb muted, `old → new` kept together, age on one right rail with the full date in its tip (Linear); a change read
   from a commit has a small commit mark whose tip names it; a reworded line folds its old and new words.

4. **`workstream.restore --change <entry id> [--apply]`** (H5): puts one field back to its value before a listed change,
   as a new edit of the work file, and records the restore. Without `--apply` it returns the line before and after and
   writes nothing (golden rule 17); it refuses an agent caller, a field that changed again since (only the newest
   change of a field restores) and what the history cannot write back: an item's Markdown words, a created, removed
   or moved line (restore the file from its revision by hand) and a thread link (`notre workstream unlink`).
5. **Not built:** H0 (behind-main notice), H2 (attribution through the landing record), H4 (board-wide "since you last
   looked" with a per-person cursor), H6 (the recap skill reading `workstream.history`), and a Restore button in the
   sheet: today restore is the operation on every channel (CLI, MCP, agent tool refused, palette).

### The command's page (2026-12-12, owner: "took 6.5s for me + output sucks & contains too much")

Measured before: the bundled `notre workstream history` took 6.1-7.2 s on the M4 (scratch home, the owner's repository);
160 ms of it was the boot (the command's recorded set boots 3 plugins, not 78), and 4-7 s was one `jj log --git` read of
200 commits, paid again on every run because the parsed changes lived only in the server process. The page was also the
raw list: 100 rows of ISO timestamps, item ids, commits and whole old → new texts.

After: the default page is 15 rows, newest first, grouped by day, each `age  kind  item words  who`, with a footer naming
what it left out (`--all · --since <ms> · --json`). It walks the newest 25 trunk commits (widening by doubling while the
page is not full, up to 200) and reads those with one `jj log --git`; `--limit` on a newest-first revset replaced
`latest(…, N)`, which evaluated the whole `files()` walk first (350 → 95 ms). Each commit's parsed changes are kept per
installation in `workstream_commit_changes` (migration `004`, keyed by commit id and roots, 90-day retention), so a commit
is diffed once in its life, not once per run. `workstream.history` answers `entries`, `total`, `more` and `commits`; a row
carries the item's words (from the working files, else the line a commit added or dropped, else `^id`). Measured after:
**0.3-0.8 s warm** (median 0.36 s over 7 runs, M4 at load 7, same scratch home), 1.1 s on the very first run of a home
(the page's commits diffed and cached once), 1.3 s warm for `--all` (3.7 s the first time, which reads 200 commits);
`--json` keeps every field. The 2026-12-11 doc above still calls this a page of an unbounded read: `--all` is the
unbounded one now.

### Visual council (replicate-best §5)

Captures: [`workstream-history-2026-12-11/`](workstream-history-2026-12-11/) (`ours-*` round 2, `ref-*` the references).

References, real pictures: Linear's Activity (`https://linear.app/docs/comment-on-issues`, the docs' own screenshot)
and GitHub's issue timeline (`https://github.com/cli/cli/issues/7412`, captured dark at 1280 with Playwright). Ours:
a seeded scratch project (four commits by two authors, an agent's link, a person's close) at 1280 and 390, dark.

| Round | Opus (lead, Claude R) ours p1/p2/p3a/p3b | Flash alex                     | Flash mathias | Top asks                                                                                                                                                                    |
| ----- | ---------------------------------------- | ------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 7.5 / 7.5 / 7 / 7 (refs 8 / 8)           | 7 / 7 / 7 / 6 (refs 8 / 6)     | empty answer  | an orphan thread row with no actor or time; `old → new` broke after the arrow; drop the sha column (one time rail); a spine through the glyphs; one row rhythm on the phone |
| 2     | 8.5 / 8.5 / 8 / 7.5 → **8.25**           | 8 / 8 (refs 6 / 6), p3 cut off | empty answer  | lighter commit mark (done, 60 %); the phone's last row under the footer mid-scroll: at scroll end it clears the footer (the sheet pads 64 px, `ours-390-end.png`), kept     |

## Appendix: round 1 answers, verbatim

Prompt (neutral, no product names of ours): [ask-prompt.md](workstream-history-2026-12-11/ask-prompt.md), sent through
`lead-tools/briefs/flash-seat.sh` to DeepSeek 4.1 Flash on two OpenCode Go accounts, text only.

### Seat 1 (Flash, mathias)

1. **Best UX products to borrow from: Linear, GitHub, Notion, Jira.**

- **Linear** for compact per-issue activity, field changes, actor attribution, keyboard-first UI, mobile-friendly rows.
- **GitHub** for immutable history, commit/PR timelines, blame, compare views, revert-as-new-commit, and API access.
- **Notion** for page-history restore UX: version list, highlighted diff, explicit restore.
- **Jira** for a disciplined issue changelog: old→new values, filters by actor/date/field, and audit-style event rows.

2. **What to copy, and what to skip**

- **Linear:** Copy the per-item timeline: day grouping, avatar/actor, verb + field, old→new inline, compact rows, filter chips for actor/type/date, keyboard command menu. Skip cycles, estimates, dependencies, rich editor.
- **GitHub:** Copy the immutable SHA model: every event links to a commit; show author/time/message/trailers; field-level diff; “revert” creates a new commit; expose same data by API. Skip branch/review/code-diff complexity for non-code users.
- **Notion:** Copy “History” panel and restore flow: version list, side-by-side/word-level diff, clear “restore this version” button that creates a new version. Skip block-level collaboration mechanics.
- **Jira:** Copy changelog structure: one row per field change with old/new values, actor, timestamp, optional reason; filters and export via API. Skip enterprise workflow config and permission model.
- **Skip everywhere:** noisy autosave events, raw line diffs as primary UX, automatic reopens/restores, editable history, and dashboards that hide the commit evidence.

3. **How to make this history good, step by step**
1. **Define an event model from git, not a second database.** The immutable commit history is the source of truth. Build rebuildable projections/cache for item history and board feed; cache is never authoritative.
1. **Make writes explicit.** The landing queue requires commit trailers such as `Items: W-12,W-13`, `Actor: agent-name`, `Reason: ...`, `Change: landed|reopened|split|restore`. Missing reason shows as “not recorded” and can be audited.
1. **Parse old/new files by stable item id into field snapshots.** Compute semantic diffs: added, state transition, description reworded, evidence added, dropped, reopened, split, removed. Show field old→new, not raw text only.
1. **Per-item view:** timeline grouped by day; each event has actor, verb, field diff, reason, commit SHA/evidence. Provide “history at this commit,” “copy link,” and “restore this version.” Restore creates a new commit with `Restore-of: W-12@<sha>`; never rewrite.
1. **Whole-board “since you last looked” view:** use a cursor = last seen landing commit SHA, stored locally per user and accepted by API as `?since=<sha>`. Compute events across all files since then. Show summary first: “3 added, 2 landed, 1 reopened, 4 reworded,” then grouped rows by item/day/actor/type. Empty state must say: “No commits since 14:02; latest landing was 13:58 by agent-x.”
1. **Phone/keyboard/API:** 390 px gets stacked cards, sticky filter chips, no wide tables; desktop gets `j/k`, `[`/`]`, `/` filters. API exposes `GET /items/{id}/history` and `GET /changes?since=<sha>` with the same event schema agents use.

1. **One idea you might not think of:** a **“restore preview” that is itself a diff.** Before an explicit restore, show: “This would change W-12 from current landed to old in-flight; it would not touch W-13; it creates a new commit.” That makes undo safe, auditable, and understandable without treating history as editable.

### Seat 2 (Flash, alex)

1. **Best products to study**
   1. **Linear** — best compact issue-history UX: readable activity feed, field-level changes, actor/time, filters, strong keyboard/mobile behavior.
   2. **GitHub Issues/PRs + commits** — best provenance and undo model: timeline, commit links, trailers, blame, permalinks, revert-as-new-commit, API.
   3. **Jira** — best field-level changelog and board/activity filtering, though heavy; useful for old→new change presentation.
   4. **Notion or Google Docs page history** — best “show me the old version and restore it” UX: dated versions, line/block diff, explicit restore.

2. **What to copy, and what to skip**
   1. **Linear**
      - Copy: compact timeline grouped by day/commit; each event says actor, field, old→new; inline description diffs; filters by actor/type/date; keyboard navigation; mobile-first rows.
      - Skip: automatic triage rules, priority scoring, custom workflow machinery, hidden automation noise.
   2. **GitHub**
      - Copy: every event links to commit SHA; commit trailers like `Item: ABC-12` / `Fixes: ABC-12`; “revert” creates a new commit, never rewrites; per-line blame/permalink; API-readable timeline.
      - Skip: PR review/CI chatter as primary board activity, unless it names items.
   3. **Jira**
      - Copy: “History” tab showing field, old value, new value, author, timestamp; activity stream with saved filters; filter by project/board/actor/date.
      - Skip: mandatory workflow fields, transition rules, email-style noisy streams, complex permission schemes.
   4. **Notion/Google Docs history**
      - Copy: version list with author/time; side-by-side or inline diff; “restore this version” as an explicit action; preview before restore.
      - Skip: whole-page restore as the only unit; you need item/field/line restore.

3. **How to make the history good, step by step**
   1. Make each line a stable item ID plus fixed fields. Require trailers or commit-body conventions naming IDs. Treat git commits as the append-only event log; never edit old commits.
   2. Parse each commit’s diff into item events: added, state changed, description changed, evidence added, dropped, reopened, split, merged. Store `item_id`, `commit_sha`, actor, timestamp, field, old, new, reason/commit message.
   3. Build a **per-item timeline**: query events for one ID, group by day/commit, show actor + field diff + commit link. Collapse noisy same-actor edits only visually; never discard events.
   4. Build a **whole-board “since you last looked” feed** from the same events. Save a per-person/per-agent cursor (last seen commit SHA or timestamp) outside the source of truth; compute changes after that cursor. Show counts by type and a grouped feed: added, landed, reworded, dropped, reopened.
   5. Cache incrementally by commit SHA/blob so thousands of items and hundreds of commits/day stay cheap. Use current-file snapshots plus event index; rebuild only new commits.
   6. Restore explicitly: pick an old item version/event, preview the diff, then create a **new commit** reverting selected fields/lines. Log the restore event referencing the old commit. Never auto-heal or rewrite.
   7. Expose the same event API to people and agents: `/items/{id}/history` and `/changes?since={cursor}` with actor, field, before, after, reason, commit. UI and agents read the same history.

4. **One idea we would not think of**
   - Make “since last looked” an **unacknowledged-change queue**, not just an activity feed. Every person/agent gets a cursor; changes remain highlighted until explicitly acknowledged or resolved. This catches “did you not update anything?” and flags suspicious rewrites, drops, and reopenings for review without making history mutable.
