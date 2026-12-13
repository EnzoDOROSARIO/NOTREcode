# Leftovers: what a person must decide about 47 abandoned copies, and the panel that makes it decidable (2026-12-07)

Question: the installation's leftovers — abandoned thread workspaces, JJ workspaces nothing owns, orphaned processes,
parked runs, expired artifacts and records in the ownership ledger — are previewed today as a Settings section of stacked
cards, each with a paragraph of prose. The owner's ask: _"the leftover settings should be dedicated to settings; leftovers
should have a dedicated panel with better UI/UX"_, replicated from the best software for the job. This note records what
today's screen actually does, the references studied, the neutral ask and the outside answers, the panel design that
follows, and how it stays one system with the Storage panel (`plugins/disk`).

Evidence for the "today" column: the code on `main@origin` as of this note, plus the owner's screenshot of
`Settings › Leftovers` (2026-12-07): **"47 leftover(s)"**, grouped by owner, the largest group
**"An owner it can no longer name · 10"**, every card carrying a long red sentence.

## 1. What the screen does today, and why the paragraph fails

The preview is an Effect UI island in Settings (`plugins/leftovers/src/ui/leftovers.ts`, 342 lines; contributed as
`SettingsSection` `leftovers.settings` in `plugins/leftovers/src/ui-metadata.ts`). It groups `leftovers.list`'s items by
**owner** (`ownerOf`: thread, test run, pid, participant, "An owner it can no longer name"), draws one card per item, and
offers Remove on the rows whose record proves the removal. It was built as the one place a leftover is seen, on the
argument that a cleanup list belongs where the cleanup settings are.

What that costs, stated as the person's tasks:

| The person needs                                               | What the screen gives                                                                                                                                                                            | Why it fails                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Decide per copy: safe, holds work, holds ignored files, in use | one card per item, the facts mixed in one `detail` sentence and one `blocker` sentence                                                                                                           | 47 paragraphs cannot be compared; the eye cannot column-align what is written as prose                                     |
| See the work that exists nowhere else                          | commits joined into a sentence by the owner's scan (`jj-leftovers.ts:179`, `held.join('; ')` → _"it still holds 2 change(s) nothing else keeps: a1b2 fix retry backoff; c3d4 (no description)"_) | not selectable, not sortable, no age or size per commit, a no-description commit reads as an error                         |
| Know what to do when it is blocked                             | `blockers.join(' ').` (`jj-leftovers.ts:186-192`): _"Land those changes (integrate them onto a bookmark) or abandon them, then run leftovers.list again."_                                       | a sentence telling the person to run a command; the action it names (land, abandon) is not on the screen                   |
| Clear the clearly-finished ones in one go                      | one Remove per card, one confirmation each, one `leftovers.remove` call per id                                                                                                                   | 30 safe copies take 30 dialogs; no selection, no total                                                                     |
| See what a copy costs                                          | nothing                                                                                                                                                                                          | the list has no size; the 2026-12-07 disk measurements (152 thread workspaces, 181 GB) show size is half the reason to act |
| Act from the keyboard                                          | one button and a dialog                                                                                                                                                                          | nothing else is reachable                                                                                                  |
| Work on a phone                                                | cards in the Settings dialog, whose layout is a two-column shell                                                                                                                                 | the very surface the person is already avoiding                                                                            |
| Keep scanning                                                  | a Refresh button                                                                                                                                                                                 | no freshness, no state, no background scan; each open re-runs `jj workspace list` and `jj log` per project                 |

Two structural problems behind the symptoms. **Ownership is the wrong first axis**: the grouping answers "who started
it", which the person rarely knows and cannot act on, instead of "what must I decide", which is the whole task. And
**the sentence is where the data went**: `Leftover.detail` and `Leftover.blocker` are `Schema.String`, so every fact the
scan established arrives as text — the only thing a view can do with it is print it.

The good news: the data is already there. `scanStale` computes the held changes (`heldOf`, one row per change id +
description) and the ignored files (`ignoredFilesIn`, with sizes) and only then flattens both into prose. The panel is
mostly a contract change plus a view, not a new scan.

## 2. The need, rephrased and asked out (ask-rephrased)

The neutral description (no product names, no screen, no code) was sent to fresh models: _a developer runs dozens of
agent sessions in parallel, each in its own copy of a repository; 50–150 abandoned copies accumulate; each holds unlanded
commits or ignored files or is in use; there is no single place to see them, so triage happens in a hurry and
destructively; the person wants one screen with the facts, grouping, per-row previews, bulk selection, keyboard and a
phone layout._ The prompt and every answer are verbatim in
[leftovers-panel-2026-12-07-seats.md](leftovers-panel-2026-12-07-seats.md). The round-2 default was sent to the same seats;
§8 records what they changed.

What the seats converged on before seeing our design:

1. **Four states, ordered by precedence**, never a sentence: `in use` > `unlanded work` > `ignored files` >
   `safe` (Sol, Vibe, Flash independently). One primary reason per row for grouping, plus counters for the rest, because
   a copy can be all four at once.
2. **The commits are the row detail**, with fixed columns (id, subject, age, changed files, diffstat), and "safe" must
   mean _nothing exists nowhere else_ — which is stricter than "not merged", so merge-state alone lies
   (Vibe: `merged, unpushed` is not safe either).
3. **Preview as a receipt, generated from the row's own data** (Docker's cleanup sheet, DaisyDisk's collector tray, Nix's
   dry run): names the exact objects, the bytes actually freed, and what cannot be undone.
4. **Bulk that keeps the risk visible**: select all safe is the one-keystroke job; rows swept in that are protected are
   shown as skipped, never silently dropped; a mixed selection gets the most conservative common verb.
5. **Keyboard as the primary input** (LazyGit's context keys, Linear's selection bar, `j/k/space/enter`), with
   destructive keys never firing without a preview.
6. **A session manifest / heartbeat** (Vibe, Sol) written by whoever creates the copy: the one idea none of the products
   have, and it makes "in use" reliable instead of inferring it from a process walk.
7. **A cached index**, not a live scan per open (all three): the list appears at once, detail loads lazily, freshness is
   shown.
8. **Content-landed detection** (Flash): patch-equivalence, so squash- or rebase-merged work is not reported as unique.
   The seats chose this over trusting reachability; it is the difference between a "safe" group a person can trust and
   one that quietly loses work.

## 3. References studied

### 3.1 GitHub: the branches list and automatic head-branch deletion

- **Anatomy.** A flat table of branches with the default branch first, per row: branch name, last update ("2 days ago" by
  the committer date), and the open-PR / merged badge; a search and a filter row above it; a trash button per row and a
  bulk selection; deleted branches offered a **Restore** button.
  ([Managing branches in your repository](https://docs.github.com/en/pull-requests/how-tos/commit-changes/managing-branches-within-your-repository))
- **The strongest lesson is not the list: it is `Automatically delete head branches`** — the option that deletes the head
  branch _when the PR merges_, so the backlog never forms. The setting lives in repository settings, next to the merge
  policy it belongs to, not in a cleanup screen.
  ([Managing the automatic deletion of branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches))
- **Taking:** one flat table with per-row state and a bulk delete; restore as the undo for a deletion; **and the
  structural fix**: when work lands, the copy becomes removable then, not in a monthly panic. Landing a workspace should
  offer "and remove the copy" at the moment it succeeds (one checkbox in the land receipt), which is where GitHub's
  auto-delete puts it.
- **Skipping:** the remote-host model (a copy's commits may never be pushed), PR-centric state as the only notion of
  "landed", and the branch list's lack of size and liveness — both of which decide _our_ rows.

### 3.2 VS Code: Source Control, worktrees, and the Worktree Cleanup editor

- **Anatomy.** One row per worktree in the Source Control Repositories view, with **Worktrees ▸ Delete Worktree**, and a
  confirmation that names the folder path; commits and changed files as the view's own rows; ahead/behind and
  `Publish Branch` for a branch with no upstream. "Deleting a worktree removes its working directory, not its branch.
  Commits on that branch remain in the shared repository history." ([Branches and worktrees](https://code.visualstudio.com/docs/sourcecontrol/branches-worktrees))
- **The agent-specific part, which is the closest product to this ask:** **Worktree Cleanup** (`Chat: Open Worktree
  Cleanup`) is a dedicated editor, not a settings page: choose an inactivity filter and a workspace, review the selected
  worktrees with their hosts, branches, paths and **estimated sizes**, clear the ones to keep, confirm, clean up. It
  "marks listed sessions done, commits nonignored changes, including untracked files, to their branches, and schedules
  the worktree folders for removal. Branches and session history are retained, so restoring a session re-creates its
  worktree. Worktrees used by other sessions or chats are protected." A CAUTION says ignored files in removed worktrees
  are deleted — _"copy out any local configuration or other ignored files you need before confirming cleanup."_
  ([Work with agents in worktrees](https://code.visualstudio.com/docs/agents/run/worktrees))
- **Measurements/states (recall, current Insiders):** a two-pane editor, an inactivity filter row at the top, a
  checkbox list of worktrees with name/branch/path/estimated size, the count of selected items in the action button, and
  a confirmation that repeats the hosts. Unknown sizes and pending/failed cleanup "do not confirm removal".
- **Taking:** a **dedicated view** rather than a settings section (the owner's ask, validated by the product with the
  same problem); retention of the branch/history while the folder goes (our `land` then `remove`); protection of copies
  other sessions use; the explicit ignored-files caution in the receipt; the inactivity filter as a saved view.
- **Skipping:** the commit-on-cleanup step (it commits everything, including things a person did not want committed);
  VS Code's one-repo-at-a-time scope; the remote-host rows (ours are local and fleet workers are a later concern).

### 3.3 Docker Desktop: Disk usage and prune

- **Anatomy.** One "Disk usage" view with four cards (Images, Containers, Local Volumes, Build Cache), each with size
  and reclaimable; the object list filtered by "In use" / "Unused"; a selection with a "Clean up" sheet that lists the
  exact objects, a total reclaimable, and disabled in-use rows.
- **Semantics.** `docker system prune` removes "unused containers, networks, images (both dangling and unused), unused
  build cache"; volumes are excluded unless explicitly asked for, "because to do so could destroy data"; each object type
  has its own prompt naming what goes ("WARNING! This will remove all dangling images."). ([Prune unused Docker objects](https://docs.docker.com/engine/manage-resources/pruning/),
  [`docker system prune`](https://docs.docker.com/reference/cli/docker/system/prune/))
- **Taking:** "unused" as a **filter over one list**, not a separate screen; rows that are in use stay visible and are not
  selectable; the bulk sheet is the confirmation (exact list + total); the destructive default is the _narrow_ one
  (dangling images) and the broad one is a second, explicitly named action.
- **Skipping:** the object taxonomy (containers vs images has no analog; our kinds are decided by the owners that
  contribute them), "prune all unused" as a single button, and any automatic prune.

### 3.4 macOS: Storage settings recommendations

- **Anatomy.** A capacity bar, then a list of categories (Applications, Documents, System Data, Developer …) each with a
  size and one recommendation row; "Review Files" opens a list of large files; "Optimize Storage" is a one-click action.
- **The lesson is half negative:** sizes are approximate and category boundaries opaque, which is why people do not trust
  it; a recommendation that does not say exactly what will be removed is the anti-pattern this panel must not repeat
  (golden rule 17).
- **Taking:** the header's "here is the pile, here is the biggest part of it, here is the one action" shape; the free-space
  fact next to the list (from the Storage panel, §6).
- **Skipping:** opaque recommendations and automatic deletion.

### 3.5 Linear: Triage and the selection bar

- **Anatomy.** Triage is an inbox per team: "a special inbox for your team … review, update, and prioritize before they
  are added to your team's workflow"; a row carries title, age, source; `j/k` move, `x` selects, a **selection bar**
  appears only with a selection and states the count plus the verbs (Accept, Decline, Snooze, Mark duplicate), and
  Decline asks for a reason. Grouping and display are independent menus ("Group by", "Order by") and saved views.
  ([Triage](https://linear.app/docs/triage))
- **Taking:** the queue framing (this is a triage inbox, not a report); the conditional selection bar with count + verbs;
  grouping and sorting as separate controls that never hide rows; a _reason_ on the destructive verb (`abandon` asks
  "why" once for the selection, which feeds the ownership ledger and the person's own later review); keyboard verbs on the
  focused row.
- **Skipping:** assignment/priority/comment semantics, notifications per row, saved views (URL state covers it), and
  Linear's "Accept into backlog" as a lifecycle — our three verbs are land, abandon, remove.

### 3.6 npkill

- **Anatomy.** A terminal list of scanned directories with **path, size, last modified**; sort by size, path or age;
  `--older-than N` as a filter; `t` toggles multi-select, `space` toggles one, `v` range-selects, `a` all,
  `Enter` deletes the selection; `/` filters; sensitive results (dependencies an app needs) are hidden by default and
  flagged with a warning when shown; `--dry-run` and `--delete-all -y` for scripts. ([npkill](https://github.com/voidcosmos/npkill))
- **Taking:** age and size as first-class columns with `--older-than` as a filter; range selection and select-all; a
  "careful" marker on rows that could break something (ours: in use, unlanded work, ignored files); the "it finds
  candidates and does not decide what is safe for you" honesty, which is why the row's reason is a fact and the action
  needs a preview.
- **Skipping:** the full-screen TUI (the TUI has its own screen), and size-only rows with no notion of work.

### 3.7 Two more the seats named

- **LazyGit** (Vibe): a footer of context keys that changes with focus, `space` select vs `enter` drill-in, and a
  list-as-confirmation for destructive acts. Taking: the key hints and the space/enter split.
- **Graphite / GitHub merge state** (Vibe): cleanup scoped to "merged only", unmerged visibly left alone. Taking: the
  ranked suggestion is a _safe_ suggestion, and everything else needs the person.

## 4. Comparison table: element → best reference → notrecode today → verdict

| Element                                         | Best reference                                     | notrecode today                                 | Verdict                                                                                               |
| ----------------------------------------------- | -------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A dedicated view for the queue                  | VS Code Worktree Cleanup                           | a Settings section                              | **Copy**: panel kind `leftovers`, Settings keeps thresholds only                                      |
| Four plain states with precedence               | Linear status, Docker "in use", npkill "sensitive" | prose in `blocker`                              | **Build** on one Schema enum, judged once in the scan                                                 |
| One row per item, fixed columns                 | GitHub branches, npkill                            | one card per item                               | **Copy**: 44 px rows, facts as columns/counters                                                       |
| Commits as rows with id, subject, age, diffstat | VS Code Source Control / GitLens                   | one sentence per copy                           | **Copy**: `leftovers.inspect` detail, monospace ids, lazy                                             |
| "Landed" is not "reachable"                     | — (seats)                                          | reachability over bookmarks/working copies      | **Build**: patch-id equivalence under a **durable** ref; a copy in another abandoned copy is not safe |
| Group by reason, or by kind                     | Linear "Group by"                                  | by owner only                                   | **Copy**: segmented group-by, reason default, kind second                                             |
| Select all safe in a group                      | npkill `a`, Linear bulk                            | none                                            | **Copy**: per-group select-all + ranked suggestion line                                               |
| Preview receipt before every action             | Docker clean-up sheet, DaisyDisk tray, Nix dry run | a title+detail confirm per item                 | **Copy**: one receipt per verb, from the row's data, exact effects                                    |
| Undo where the tool allows it                   | GitHub restore, `vcs.undo`                         | none                                            | **Copy**: abandon is undoable (`vcs.undo`); remove is not, and says so                                |
| In-use protection                               | Docker in-use rows, VS Code protected worktrees    | `ownerGone` only; liveness not on the screen    | **Copy**: liveness seam; protected rows visible, struck-through, skipped                              |
| Delete at the moment of success                 | GitHub auto-delete head branches                   | none                                            | **Copy**: "and remove the copy" in the land receipt                                                   |
| Age + size columns, `older than` filter         | npkill                                             | none                                            | **Copy**: from the Storage panel's numbers, not a second walk                                         |
| Keyboard-first triage                           | Linear, LazyGit                                    | one button                                      | **Copy**: keys are typed page commands, shown in the palette                                          |
| Cached index, lazy detail                       | Sol/Vibe/Flash                                     | live `jj` per open                              | **Build**: one snapshot, `asOf` per kind, background rescan                                           |
| Session manifest / heartbeat                    | seats' idea (no product)                           | the ownership ledger already has an owner + pid | **Adapt**: extend `leftovers.own` with a heartbeat, do not add a second manifest                      |
| Opaque "recommended cleanup"                    | macOS Storage (anti-pattern)                       | —                                               | **Reject**                                                                                            |

## 5. The design: a Leftovers panel

### 5.1 Placement and ownership

1. A panel kind `leftovers` (`plugins/leftovers/src/ui-metadata.ts`): title "Leftovers", icon `trash`, **multiple: true** (two
   panels keep their own grouping, filter and selection, plugin rule 7), openable from the launcher, the palette
   (`Open Leftovers`) and the Storage panel's cross-links. It is a normal dock panel: tabs, splits, URL state.
2. **Settings keeps only the settings**: the 342-line island is deleted, and the generic Settings form draws the plugin's
   config (`olderThanDays`, `kinds`, `autoScan`, `autoScanIntervalDays`). If discovery suffers in the visual council, the
   fallback is one 40-line island drawing a single "Open the Leftovers panel ↗" button above that form — never the list.
3. The TUI's `/leftovers` screen stays (its own surface) and reads the same `leftovers.list`; phase 2 gives it the same
   reason grouping and the `l`/`d`/`r` verbs where its rows allow.
4. The CLI keeps `notre leftovers` and gains the same verbs, generated from the operations (`leftovers.land`,
   `leftovers.abandon`), so a person who lives in the terminal never opens the panel: golden rule 3 from one
   declaration.
5. An agent gets the reads (`leftovers.list`, `leftovers.inspect`, `leftovers.preview`) and never the writes without a
   person: `land`/`abandon`/`remove` are `authority: 'human'` (the existing approval path, plugin rule 2).

### 5.2 The data the view needs (contract changes)

`Leftover` today is `{id, kind, title, detail, since, removable, blocker, owner, ownerGone}`. The panel needs facts, not
strings, so `Leftover` gains (all derived once in the scan, never in the view):

| Field          | Type                                                                           | Why                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reason`       | `Literal('in-use' \| 'unlanded' \| 'ignored-files' \| 'unreadable' \| 'safe')` | the group and the chip. **It is a grouping label only, never the row's facts**: round 2's correction — an `in-use` copy can hold three unlanded commits, and hiding them under the group is how work gets lost |
| `reasons`      | `Array<Reason>`                                                                | every reason that is true, in precedence order; filters match any. `safe` is only true when `reasons` is empty (nothing else holds it), so "select all safe" means _nothing to lose_, not _labelled safe_      |
| `project`      | `string \| null`                                                               | the "Group by project" axis and the section header                                                                                                                                                             |
| `path`         | `string \| null`                                                               | the second line of the row, the copy action, the Storage join                                                                                                                                                  |
| `sizeBytes`    | `number \| null`                                                               | from the Storage panel's seam (§6); `null` draws `?`                                                                                                                                                           |
| `commits`      | `number` (`0` when none)                                                       | the counter `3 commits`, drawn on **every** row whatever its group                                                                                                                                             |
| `ignoredFiles` | `number`                                                                       | the counter `4 ignored files`, likewise                                                                                                                                                                        |
| `inUse`        | `{ by: string; pid: int \| null } \| null`                                     | `in use — node 4321`, and the blocker as an action                                                                                                                                                             |
| `blockers`     | `Array<{ id: string; message: string; action: LeftoverAction \| null }>`       | the sentence becomes data: one line, one button                                                                                                                                                                |

The prose fields stay (the CLI prints them; a person reading `notre leftovers` still gets a sentence) but the panel never
renders them.

`leftovers.inspect` (new, query, `{ ids }` → `LeftoverDetail`): the row's expansion, on demand:

- `commits[]`: `changeId`, `commitId`, `description`, `at`, `filesChanged`, `insertions`, `deletions`,
  `landed: 'durable-ref' | 'content' | 'other-copy' | 'no' | 'unknown'` and `pushed: boolean` — the round-2 correction:
  **only a durable ref makes work safe.** `durable-ref` means reachable from a bookmark or a remote bookmark;
  `content` means a patch-equivalent commit is under a durable ref (squash/rebase-merged, so the original id is gone);
  `other-copy` means the same change exists only in another abandoned copy, which is **not** safe — the row says
  `same change in 2 copies` and the expansion groups the siblings, so one is landed and the others become removable;
  `unknown` is a doubt and keeps the copy out of the safe group.
- `ignoredFiles[]`: `path`, `sizeBytes`, `looksSecret` (a name-and-pattern judgement, never the contents).
- `inUse`: the same answer as the list, re-read at expand time.
- `target`: what land would target (the project's base bookmark, or the bookmark a stray `jj` workspace would get).
- `error`: why it could not be inspected, with the next step.

`leftovers.preview` (new, query, `{ action, ids }`): the receipt (§5.5), one shape per action, and a **plan**: an
ordered list of steps (`land`, `rescue`, `remove`) so a copy that needs "land, then remove" or "save the ignored files,
then remove" is one review and one confirm, not three screens. `leftovers.land`, `leftovers.abandon`, `leftovers.rescue`
and `leftovers.remove` take `confirm: true` **and** the preview's `expectedToken`; an item whose identity or state changed
since the preview (a stable copy id — real path plus the copy's current commit — was re-read) returns a fresh receipt and
changes nothing. Reads stay reads: the seam `leftovers.scan`/`leftovers.reap` keeps its two halves (design note 1 in the
plugin's README stays true).

A cached snapshot, because 47 rows must open fast: the scan's result is stored (a small table keyed by kind and id, with
`walkedAt`), `leftovers.list` serves it with a per-kind `asOf` and `state`
(`fresh | stale | running | failed | never`), and a refresh runs in the background under a span
(`leftovers scan`), one at a time, cancellable. Opening the panel never runs `jj` per row; `inspect` runs the per-row
commands only for the row expanded. Freshness is per kind, because a process scan is instant and a `jj` scan is not.

### 5.3 The screen

**Header.** Title `Leftovers`, the count, and one summary line that is a fact, not a helper sentence:
`39 safe · 44.2 GB · 5 hold work · 2 in use` (counts and bytes from the same snapshot). Actions on the title row:
`Group: Reason ▾` / `Sort: Size ▾` (compact selects, ux-pattern N2) and `Rescan` (`⟳`, disabled while a scan runs, the
scan state next to it: `scanning 41 of 152…`). The ranked suggestion is the row directly under the header, a button:
`Clear the 39 safe copies · 44 GB…` → opens the remove receipt with those ids, reviewed not executed.

**Toolbar.** A search field (`/`, filters on title, path, project, kind), the state chips (`All 47 · Safe 39 · Work 5 ·
Files 2 · In use 2` — the chips are the reason filter, with counts), the kind filter (`All kinds ▾`: workspace,
jj-workspace, process, run, artifact, owned), and `Older than: 7 days ▾` (the grace period as a view, npkill's
`--older-than`). All of it is URL state (`p.leftovers.<panel>.group|sort|reason|kind|older|q`), so a link to "safe
workspaces older than 30 days" works and Back restores it.

**The table.** A real table: one sticky header row (`□`, Item, Reason, Work, Size, Age, `⋯`), rows of 44 px, grouped by
an expandable header (`▸ Safe · 39 · 44.2 GB`, with `Select all 39`), and each row:

| Cell   | Content                                                                                                                                                                                                                                                        |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `□`    | selection checkbox (44 px target on a phone; `X` from the keyboard)                                                                                                                                                                                            |
| Item   | title (`agent-web-ux-r84-leftovers`), second line: the path in mono, middle-truncated, the thread link and the project; `owner gone` as a chip, not a word inside a sentence                                                                                   |
| Reason | one chip, glyph + word: `● safe`, `◆ holds work`, `▲ ignored files`, `■ in use`, `? unreadable`; a second, smaller counter when `reasons` has more (`+2`). Round 2: the chip groups, the counters tell the truth, so an `in use` row still reads `◆ 3 commits` |
| Work   | `3 commits · 41 KB` and `4 files · 128 MB` as counters (`—` when none), drawn on every row; `same change in 2 copies` when `landed` is `other-copy`; a click expands                                                                                           |
| Size   | `2.4 GB` in `tabular-nums`; `?` with `title`/tooltip "Storage is off" when the seam answers null                                                                                                                                                               |
| Age    | `18 d` (last write), absolute date on hover and for the screen reader                                                                                                                                                                                          |
| `⋯`    | the one primary action as an icon button (`Land…` / `Remove…`) and a menu with the other two                                                                                                                                                                   |

Worst cases the row must survive: a 200-character path (truncate in the middle, the tail is the discriminating part), a
commit description with no space in it, 0 commits (`—`, not `0`), unknown size, a kind whose scan failed (a row in a
group `Unreadable · 3` with the reason and a `Retry`), and 500 rows (virtualized list; the header stays).

**The expansion** (in place, never a modal — the comparison is the point; a side peek is the second choice if the lane is
wide): the path with `Copy` / `Open folder` / `Open in Files`; the in-use line naming the owner (`node 4321, started
inside this copy`) with **links, not kills**: `Open the session` / `Show the process` / `Remove when the turn ends`
(round 2: killing work is not a casual cleanup action); **the commits table** (Change, Commit, Subject, Age, Files, +/−,
state `on a bookmark | pushed | landed by content | same change in 2 copies | local only | ?`), each commit selectable
with its own `Land…` / `Abandon…`; **the ignored files table** (Path, Size, `looks secret`), each with `Reveal` (never
read) and the group action `Save these 3 files…` (`leftovers.rescue`); the blockers, each a line with its button
(`Land the 2 commits first`, `Remove when the turn ends`, `Save .env first`) — and every one of them the first step of
the same plan the receipt runs. It is `leftovers.inspect`'s answer, loaded when the row opens, with a skeleton the size of
the table (ux-patterns S3).

**The selection bar.** Appears only on selection, docked at the bottom of the panel (44 px, not covering rows):
`5 selected · 12.4 GB · 4 safe, 1 holds work` with `Clear`, `Land…`, `Abandon…`, `Remove…` — each enabled only when every
selected row can take it, and each opening the receipt for the whole selection. `Select all in group` sits on the group
header; `Select all safe` sits in the header's suggestion line and takes only rows whose `reasons` is empty. Rows swept in
that are protected appear struck-through with `skipped — in use` in the receipt, never silently dropped.

**The receipt is a review pane, not a modal** (round 2: a dialog loses the comparison and a long red warning is the
anti-pattern). It docks over the selection bar and grows upward to at most 60 % of the pane, the rows stay visible above
it, `Esc` closes it and changes nothing; on a phone there is no room, so it is a full-height sheet with a sticky footer.
The 60 % cap is why the rows and the receipt can be checked against each other: the receipt prints the same numbers as
the rows because both come from one snapshot.

**States.** Not read yet: skeleton rows (44 px, six of them). Reading: the previous snapshot dimmed, marked
`as of 4 min ago`, never an empty box. Read and nothing: `Nothing left over.` (one line) — with `Rescan`. A kind that
failed: its group header says so with the message and `Retry`; a kind with no owner: `processes · unavailable · enable
the processes plugin`. Filtered empty: `No leftovers match`, with `Clear filters`. Never a spinner without a count.

**Phone (390 px).** One column, per row two lines, with a **fact-priority rule** (round 2's missing element: two lines
cannot hold every fact, so what stays is named): line 1 `□` + title + reason chip; line 2 **work counter + size + age**,
the action as an icon button at the end (44 px). Path, project, owner, blocked action and every commit stay one tap away
in the expansion. Priority, when even line 2 is too tight (a 320 px dock, a long title): `work counter > size > age`;
nothing is ever dropped, only moved. The group-by/sort/filter collapse into one chip `Safe ▾` opening a sheet;
the selection bar becomes a bottom bar above the safe area; the receipt is a full-screen sheet with the destructive
button in a sticky footer, separated from the scroll path by a divider; the commits table scrolls horizontally inside its
own frame (the only horizontal scroll, with a fade at the edge, as the Markdown table frame already does). No fact is
dropped on a phone — only decoration.

**Accessibility.** Numbers are `tabular-nums`; every state is a glyph **and** a word (DESIGN rule 9); the checkbox has a
label naming the item; the group header is a real button with `aria-expanded`; the expansion is `aria-expanded` on the
row's disclosure; the receipt is a dialog that traps focus and restores it; the "size unknown" is a `?` with an
accessible name, never a blank cell.

### 5.4 Keyboard

Every key is a typed page command (golden rule 12), so the palette lists it with its key and WebMCP/TUI/replay drive the
same command. In the panel:

| Key                      | Command                                                               |
| ------------------------ | --------------------------------------------------------------------- |
| `j` / `k`, `↓` / `↑`     | move the focused row (`page.leftovers.next` / `previous`)             |
| `space` / `x`            | toggle the focused row's selection                                    |
| `Shift` + move           | extend the selection                                                  |
| `a`                      | select all in the focused group (safe rows only when the group mixes) |
| `→` / `Enter`            | expand the focused row; `←` / `Esc` folds it back                     |
| `/`                      | search; `Esc` clears                                                  |
| `1` `2` `3` `4`          | group by reason, kind, project, session                               |
| `s`                      | cycle the sort                                                        |
| `l`                      | `Land…` for the selection or the focused row                          |
| `d`                      | `Abandon…`                                                            |
| `r`                      | `Remove…`                                                             |
| `?`                      | the shortcut sheet                                                    |
| `G` then `S`/`W`/`F`/`U` | jump to the Safe / Work / Files / In use group                        |

No key acts without its receipt: `l`, `d`, `r` open the preview; the receipt's primary button takes `Enter`. Keys are
inactive while a text field has focus; the row's focus ring is `:focus-visible` and the sticky header never covers the
focused row.

### 5.5 The three receipts (golden rule 17)

One sheet per verb, generated by `leftovers.preview` from the same snapshot as the row, and re-validated at execution.

1. **Land** (`leftovers.land`, delegating to `workspaces.integrate` for a thread workspace, `vcs.bookmark.set` for a stray
   `jj` workspace): target (the project's base bookmark, or `leftovers/<name>-<date>` for the stray one), the exact
   commits with their subjects and diffstat, `2 commits · 4 files · +38/−12`, the conflict warning when the base moved
   (`2 files conflict: Land stops at the conflict, nothing is forced`), the sibling copies holding the same change
   (`also in 2 copies; this lands this one`), never pushes, and one checkbox: **`Remove the copy when this lands`**
   (GitHub's auto-delete lesson). Primary: `Land 3 commits`.
2. **Abandon** (`leftovers.abandon` → `vcs.abandon` per commit): the exact commits that leave the history, one line that
   this is reversible from the repository's own operation log (`vcs.undo`), and — for a selection — one reason field
   (Linear's Decline asks why; the reason is recorded in the ledger and shown in the Ownership panel). Primary:
   `Abandon 3 commits`, secondary `Cancel`. The rows stay in the list until the scan confirms them.
3. **Remove** (`leftovers.remove` → each owner's op): the folder path, the bytes that will actually be freed (from the
   Storage seam, with `?` when unknown and the honest line "Space is measured by the Storage panel"), the ignored files
   that will be destroyed (each row with its size, secrets flagged) **with the escape hatch first**: `Save these 3 files…`
   (`leftovers.rescue`) that copies them to a folder the person picks and then makes the copy removable, the processes
   that would be affected (named and linked, never killed from here), `This cannot be undone.` with the one thing that
   makes it survivable: a copy that still holds work cannot be selected for removal at all (`reasons` must be empty of
   `unlanded`), because abandoning its commits is a decision of its own. Primary: `Remove 12 copies`. A bulk remove of
   more than one copy is the one action that takes a **typed confirmation** (round 2: any irreversible bulk, not only
   bulk abandon), naming the count and the total bytes.

A blocked item is listed in the receipt as blocked with its action ("2 skipped: in use — stop the session"), and the
receipt's primary names only what will happen: `Remove 10 copies` when 2 of 12 are skipped.

### 5.6 Settings, scanning, and what the panel deliberately is not

1. **Settings:** `olderThanDays` (grace, default 7), `kinds` (which kinds to fan out over), `autoScan` (default **off** —
   a periodic scan spends machine time; plugin rule 1 in Writing plugins, and the owner decides to turn it on),
   `autoScanIntervalDays` (default 1). Nothing else lives in Settings.
2. **Scanning:** on open, the panel serves the snapshot and starts a background scan when the snapshot is older than the
   interval; one scan at a time; each kind reports its own state; a failed kind never hides the others (the current
   behaviour, kept).
3. **Not a dashboard:** no volume chart (that is Storage), no timeline, no "cleanup score". One list, one decision per
   row, one receipt per verb.
4. **Not a second landing system:** land delegates to `workspaces.integrate` / `vcs.bookmark.set`; abandon to
   `vcs.abandon`; rescue copies files through `artifacts.add` (or the folder's own write path); remove to each owner's
   operation. The leftovers plugin never signals a pid or deletes a folder itself (its existing rule).
5. **No dedupe of work it does not own:** two copies holding the same change are grouped in the expansion and the
   receipt lands the one the person picked, naming the siblings; it never auto-picks which copy's work survives (round 2).
6. **Not a cron nag:** the panel does not notify. When a scan finds _new_ unlanded work and `autoScan` is on, it may add
   one inbox row per day (`inbox` attention item, one action "Review leftovers"), never a desktop notification per item.

### 5.7 Build order (each with the test that fails first)

1. **Contract and scan:** `reason`/`reasons`/`commits`/`ignoredFiles`/`inUse`/`blockers`/`sizeBytes` on `Leftover`; the
   precedence computed once in `plugins/leftovers` (a pure `reasonOf`), every owner keeping its own facts. Tests: a
   workspace with 2 held commits and 1 ignored file is `unlanded` with both counters; an in-use copy is `in-use` even
   with commits; a failed scan is `unreadable`.
2. **Cached snapshot + `leftovers.inspect`:** the scan stores rows with `walkedAt`; `list` serves them with `asOf` and
   `state`; `inspect` reads one row's commits and files. Tests: a second `list` runs no `jj`; a stale snapshot says so;
   `inspect` on a vanished workspace answers a refusal with the next step.
3. **The panel, read-only:** header, toolbar, table, grouping, sorting, expansion, states, phone. Tests: grouping by
   reason and kind; the size cell draws `?` when the seam is absent; the four states; the `data-` attributes the tests
   drive.
4. **The receipts and the writes:** `leftovers.preview` (with its plan), `leftovers.land`, `leftovers.abandon`,
   `leftovers.rescue`, the stable-copy-id `expectedToken` on all four writes. Tests: a preview changes nothing; a stale
   token returns a fresh receipt and changes nothing; land with a conflict stops and reports; land names a sibling copy and
   does not touch it; abandon is undone by `vcs.undo`; rescue copies the ignored files out and then the copy is removable;
   remove refuses a copy that holds work; a bulk remove skips the protected rows, names them, and requires the typed
   confirmation.
5. **Keyboard, selection bar, URL state:** the key table above as page commands; the palette rows; the selection in the
   URL. Tests: `x` then `a` selects a group; `r` opens the receipt and `Esc` closes it without acting; a reload with
   `?reason=safe` restores the filter.
6. **Settings shrink and the cross-links:** delete the Settings island, keep the form, add `page.leftovers.open`, the
   Storage links, and the "remove the copy when this lands" checkbox. Tests: the Settings section draws no list; the
   land receipt's checkbox removes the copy after a clean land.
7. **Then the visual council** (median ≥ 8) next to VS Code's Worktree Cleanup, Docker's clean-up sheet and Linear's
   triage, at 1280 and 390 with realistic data (47 rows, a blocked row, a group with 39, one failed kind).

Budgets to prove: `leftovers.list` from the snapshot under 50 ms for 200 rows; first paint under 200 ms; a background
scan of 152 workspaces measured once on this Mac and recorded in `verification/bench/` (the disk panel's walk is the reference).

## 6. Leftovers and Storage: one concern each, one system together

The Storage panel (`plugins/disk`, designed the same day in its own helper thread's
`docs/research/disk-usage-2026-12-07.md`, not on `main`; plan
[row 27](../../plans/work/README.md) and VISION line 30) measures bytes per thread workspace, dependencies, scratch, artifacts, shared stores and the volume, and its
Threads table is ranked by reclaimable space. That table and this one contain the same workspaces. The rule that keeps
them from becoming two lists:

1. **Split by question, not by object.** Leftovers answers _"what must I decide about this copy?"_ — eligibility: safe,
   holds work, holds files, in use — and its verbs are land, abandon and remove. Storage answers _"where did the bytes
   go, and what frees them?"_ — volume, stores, unique vs shared bytes, reclaim receipts — and its unit is a root or a
   store. A row that appears in both appears for a different reason and with a different default action.
2. **One row identity.** Both key a workspace by its real root path (`Workspace.root`), so a cross-link is a path, not a
   lookup. Leftovers ids stay `leftover:<kind>:<key>`; Storage keeps its root ids. Neither plugin imports the other:
   the join is the path in a URL param (`p.leftovers.<panel>.path=<root>`), and `page.panel.open` carries it.
3. **One measurement, one owner.** Leftovers **never measures bytes**. Its size cell reads a new seam
   `leftovers.size` (query, `matchKey: kind`), contributed by `plugins/disk` when it is loaded and answered from its
   snapshot; `null` when it is off, and the cell draws `?` with "Storage is off" (golden rule 1: the panel still works;
   golden rule 19: unknown is not zero). Nothing in `plugins/leftovers` walks a tree. (Alternative rejected: having
   leftovers call `disk.usage` directly, which would make one plugin a hard dependency of the other's list.)
4. **One liveness answer.** "In use" (a turn is running, a supervised process's cwd is inside, a write within the
   window, an unknown owner) is judged once, by the seams that already exist (`leftovers.ownerGone`, the processes
   supervisor, thread status) behind a small `leftovers.liveness` seam (`{ path }` → `{ state, by, pid }`). Both panels
   ask it; Storage's fail-closed reclaim and Leftovers' `in-use` chip cannot disagree.
5. **One removal operation.** `workspaces.remove` is the only thing that forgets and deletes a workspace, and it refuses
   unintegrated work. Storage's reclaim of a _workspace_ therefore delegates to the same eligibility receipt and the same
   operation; Storage's own reclaim is for dependencies, scratch, artifacts and stores — things Leftovers does not list
   and must not delete. A workspace holding work is never reclaimed from Storage: its row shows `Review in Leftovers` and
   opens this panel filtered to that path.
6. **Cross-links both ways.** Leftovers' size cell says "measured by Storage"; Storage's thread rows carry `Review
   leftovers (5)` when that workspace is a leftover, and its header's "unused" figure links here. The two panels open
   side by side and each keeps its own state.
7. **One panel with a disk column** was the alternative. Rejected: the merged table needs both plugins' headers (a volume
   bar, store rows, unattributed bytes) and a 12-column row; it mixes two units (a store has no eligibility, a process has
   no bytes); and either plugin being switched off would break the merged view, where two panels degrade to a `?` and a
   link. If the lead prefers one surface, the cheap version is Storage's thread table gaining a `Reason` column and
   Leftovers becoming a saved filter of that table — that is a second implementation of this panel and needs the written
   reason golden rule 15 asks for.
8. **Who goes first:** the panel needs a scan to exist regardless of Storage. Leftovers can land before `plugins/disk`
   (size cells `?`); the seam and the cross-links land with whoever is second. The interfaces are two queries and one
   path param, so the order does not matter.

## 7. Adopt / adapt / reject log (adopt-from-reference)

| Item                                        | Source                           | Verdict    | Why                                                                 | Where it lands                  | Proof (phase 2)                                             |
| ------------------------------------------- | -------------------------------- | ---------- | ------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| A dedicated view, not a Settings section    | VS Code Worktree Cleanup         | **adopt**  | The product with this exact problem put the queue in its own editor | panel kind `leftovers`          | test: the panel opens, the Settings section draws no list   |
| Auto-clean at the moment work lands         | GitHub auto-delete head branches | **adopt**  | The backlog never forms                                             | land receipt checkbox           | test: a clean land with the box removes the copy            |
| Flat table, per-row state, bulk delete      | GitHub branches                  | **adopt**  | 47 rows need columns, not cards                                     | the table                       | screenshot 1280/390                                         |
| Branch retained while the folder goes       | VS Code worktrees                | **adopt**  | Our land-then-remove is the same promise                            | land receipt                    | test: land keeps a bookmark, remove deletes only the folder |
| Protected by use, shown not dropped         | VS Code cleanup, Docker in-use   | **adopt**  | A hidden row is a lie about the pile                                | selection receipt skipped list  | test: in-use row skipped and named                          |
| "Unused" as a filter, narrow default        | Docker prune                     | **adopt**  | Broad destruction is a second, named action                         | reason filter, suggestion line  | test: the suggestion contains safe rows only                |
| Selection bar with count and verbs          | Linear triage                    | **adopt**  | Keyboard path and bulk in one                                       | selection bar                   | test: bar appears on selection only                         |
| Group-by and sort independent               | Linear Display                   | **adopt**  | Grouping must never hide rows                                       | toolbar                         | test: sort applies inside groups                            |
| Reason asked on responsibility-taking       | Linear Decline                   | **adapt**  | Recorded in the ledger, not demanded every time                     | abandon receipt                 | test: a reason is stored on the ledger row                  |
| Age + size + `older than`                   | npkill                           | **adopt**  | Two dimensions decide a copy                                        | columns + filter                | test: filter hides younger rows                             |
| Range select, select-all                    | npkill                           | **adopt**  | 30 safe copies in two keys                                          | keys `x`/`a`/shift              | test: extend by shift                                       |
| Cached index, lazy detail                   | Sol/Vibe/Flash                   | **adopt**  | 152 workspaces cannot scan per open                                 | snapshot + inspect              | test: second list runs no `jj`                              |
| Content-landed detection (patch-id)         | Flash round 1                    | **adopt**  | Reachability lies after squash/rebase                               | `landedElsewhere`               | test: a cherry-picked commit reads `content`                |
| Session manifest with a heartbeat           | Vibe round 1                     | **adapt**  | The ownership ledger already records owner + pid; extend it         | `leftovers.own`                 | test: a heartbeat makes a copy in-use until it expires      |
| Recommendation that does not name what goes | macOS Storage                    | **reject** | Golden rule 17                                                      | —                               | —                                                           |
| Auto-prune / auto-delete without a person   | Docker prune defaults            | **reject** | The person decides removal                                          | —                               | —                                                           |
| Commit everything on cleanup                | VS Code Worktree Cleanup         | **reject** | Commits work nobody reviewed                                        | land/abandon do it deliberately | —                                                           |
| Sunburst/treemap as the screen              | DaisyDisk/GrandPerspective       | **reject** | Answers "which file", not "which copy"                              | —                               | —                                                           |
| A second panel that lists bytes             | merging with Storage             | **reject** | One concern one system; the split and seam are §6                   | —                               | —                                                           |

## 8. Round 2 (the default design shown to the seats)

Recorded after the round-1 answers so the critique cannot rewrite them; prompt and answers verbatim in
[leftovers-panel-2026-12-07-seats.md](leftovers-panel-2026-12-07-seats.md). Both seats kept the two-panel split at the ownership level and corrected six things, all folded into §5 above:

1. **A reason groups; it never hides facts** (both). An `in-use` row still shows its commits and its files; `safe` is
   `reasons` empty, not a group label, so "select all safe" cannot sweep a copy that holds work.
2. **"Safe" needs a durable ref** (Sol). Patch-equivalence inside another abandoned copy does not make work safe: the
   `landed` states became `durable-ref | content | other-copy | no | unknown`, and `other-copy` groups sibling copies and
   is never safe.
3. **A plan, not a verb** (Flash): a copy may need land-then-remove or save-then-remove, so the receipt carries an
   ordered plan and `leftovers.rescue` becomes the missing escape hatch for ignored files that exist nowhere else.
4. **Revalidation with a stable copy id** (both): the preview token is the copy's real path plus its current commit, so a
   receipt cannot delete what changed under it.
5. **A receipt is a review pane, not a modal** (Flash dropped modal confirmations); comparison survives, and a long red
   warning sentence never comes back.
6. **Do not kill from the cleanup panel** (Flash downgraded auto-stopping a session): a blocker links to the session or
   the process and offers "remove when the turn ends".

Sol's missing element, a **mobile fact-priority rule**, is now written into the phone layout (work counter > size > age on
line 2, the rest one tap away). Flash's concern about the split is real at the UI level: the answer is §6's rule that
Storage's per-copy rows carry no verbs of their own — the destructive verbs and the receipts live only here — and, if the
lead wants it stricter, Storage shows an aggregate "N leftover copies · X GB" row plus a link and per-copy bytes appear
only in this panel's expansion.

**Who disagreed, and how it was settled:** nothing on substance. Sol wanted reachability defined against durable refs
(taken); Flash wanted the reason/a-work split and the plan (taken). Flash preferred the stricter Storage split; §6 records
both readings and picks the looser one so the Storage panel keeps the per-thread table its own design promises, with its
workspace verbs removed.

## 9. Decision and what shipped

The lead said go on 2026-12-07 with three calls, all recorded below: Settings keeps its form **plus** a one-button
"Open Leftovers ↗" row; `land` and `abandon` are new person-only operations, previewed first (golden rule 17); the
scan snapshot stays inside each plugin for now, with extraction deferred to a row in
[plans/31-deferred.md](../../plans/31-deferred.md) ("merge the walkers when a third one appears").

**Built in that session** (plan row 28, same commit as this update):

1. **Contract and judgement** (`plugins/leftovers/src/contracts.ts`, `reason.ts`, `actions.ts`): every reason a copy needs
   a decision (`in-use`, `unlanded`, `ignored-files`, `unreadable`) with safe as their absence; the row's counters, size,
   holder and blockers; `leftovers.inspect` (the commits and ignored files as rows), `leftovers.preview` (the receipt and
   its token), and `land` / `abandon` / `rescue` as **person-only** writes that take the token back. The tests are
   `test/actions.test.ts` (what each verb may do, what the token covers).
2. **The panel** (`src/ui/panel.ts`, panel kind `leftovers`): the table, the reason chips, group by reason/kind/project,
   sort by size/age/name, the inline expansion, the selection bar, the receipt pane, the four states, the phone layout,
   and the keys `j`/`k`/`x`/`a`/`l`/`d`/`r`/`Esc` as page commands. URL state holds grouping, sorting, the reason filter,
   the search, the selection and the `path` a cross-link carries. Tests: `test/panel.effect.test.ts`.
3. **Settings in Settings** (`src/ui/settings.ts`, about 50 lines replacing 342): one sentence, one button, and the
   plugin's own config form under it — grace period, kinds, auto-scan and its interval (`autoScan` off by default: a
   periodic scan spends machine time, so it is a switch, not a surprise). Test: `test/settings.effect.test.ts`.
4. **The owners answer their own work** (`plugins/workspace-jj/src/leftover-actions.ts`): `leftovers.detail` reads the held
   changes and ignored files of a thread or stray JJ workspace, `landWork` integrates a thread workspace or bookmarks a
   stray one as `leftovers/<name>`, `abandonWork` drops each change through `vcs.abandon` (Undo brings it back). The two
   scans now carry `commits`, `ignoredFiles`, `path`, `project` and per-blocker actions.
5. **One system with Storage, in the end**: `plugins/disk` shipped `disk.sizes` (batched, from its own snapshot) and
   `disk.liveness`, and removed its per-workspace verbs. Leftovers calls both **by operation id** and decodes once at that
   boundary; a missing Storage panel means `?` bytes and an unknown holder, never 0 and never idle. It links out to
   `disk` with the same root path, and Storage links in with `params.path`. The VISION line is §10.133, not §5.30: the
   disk design owns §5.30, and one session's line does not overwrite another's.
6. **Proof**: five scenes (`ui/scenes.ts`) — the tray at 1280 and 390, empty, loading, failed — plus the feature map.

**The visual council, and where it stands.** Three rounds against the panel's own captures (1280 and 390, the
opened row showing its commits), scored /10 by two DeepSeek 4.1 Flash seats through the seat script; no reference
screenshot could be paired, so each round judged the panel against the references described here rather than beside their
pixels — a gap in the method, recorded rather than hidden.

| Round | Seat A | Seat B | Median | What the seats named, and what changed                                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | ------ | ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 4.6    | —      | 4.6    | Row verbs looked truncated; the "remove is blocked" rule invisible; `1 files` grammar; status dots in the wrong colour jobs. Fixed: full verbs (`Land`, `Abandon`, `Save files`, `Remove`) with a preview tip; an in-use copy names its holder instead of offering a refused verb; plural counts; the reason glyph/word carries every state with attention = warning and doubt = danger; the summary became one decision line.    |
| 2     | 6.2    | —      | 6.2    | The holder sat where the verbs belong; zero counters inconsistent; phone rows four lines tall; absolute date in the summary; `Select all` on a one-row group; `Looks secret / yes`. Fixed: the holder moved beside the reason; an em dash for nothing; a phone hides the wide verb (the overflow and the receipt carry it); the summary's age is relative; `Select all` hidden on singles; the ignored-file flag reads as a word. |
| 3     | 7      | 4      | 5.5    | Seat A: mobile summary wraps, unknown `?` unexplained, zero-count chips look enabled. Seat B contradicted round 2 (asked for the holder back in the action column) and misread two items; both kept the contrast of monospaced paths and the mobile filter wrapping as gaps. Fixed after the round: paths at 12 px in a readable role.                                                                                            |

**After round 4** (the lead's four concrete fixes, added and **not rescored**: they stopped the rounds): the phone's
commit rows stack (subject and state, then ids, then age and lines) instead of a six-column grid, one main verb stays
beside '⋯' on a phone with the receipt carrying it, the open row shows a turning chevron and its title button says
`aria-expanded`, and each verb states its consequence in the row in a quiet line ("keeps a bookmark", "copies them out",
"cannot be undone"), with the selection bar saying which of the two destructive verbs can be taken back.

**Round 4, on real references and chrome-free captures** (the lead's ask): three image seats — DeepSeek 4.1 Flash on two
accounts and codex/GPT Sol with `-i` — scored the panel cropped to its own island (1280 and 390) beside GitHub's branches
page and Docker's prune docs, each saved with its URL in
[leftovers-panel-2026-12-07-refs](leftovers-panel-2026-12-07-refs/SOURCES.md). Scores: **6, 4 and 6 (median 6)**. What they
agreed on, and what is still missing: the phone's expanded commit table (columns collide; stack the commits instead of
scrolling a wide grid), the main verb disappearing into `⋯` on a phone (keep one visible), a clearer disclosure state for
the open row, and the consequence of Abandon/Remove in the row itself. Seat B misread the UI as all monospace and seat A
saw a plural typo that was fixed in the same pass.

The median never reached the 8 the golden rules ask for, and the seats disagreed with each other about the in-use
placement, so the rounds stopped there instead of chasing votes (owner rule 11: three rounds under 8, send the scores).
What is still open, in the order the seats ranked it: the phone header's summary line and filter chips (one row or a
sheet), an explicit `Not measured` affordance for `?`, hiding a reason chip whose count is zero, a real action column
header, and a side-by-side pass against an actual reference capture. The tip is therefore **not** council-approved: it
is a working, tested panel waiting on that bar.

**Not built, named honestly:** insertions/deletions per held commit read 0 (the `jj` template exposes file count, not line
counts per commit; a per-commit `jj diff --stat` would cost a process per commit); patch-id content equivalence
(`landed: 'content'`) is still a `?`, so "already landed by content" is not claimed; the displayed plan is one step, not an
ordered `rescue → remove`; the kind filter has no control of its own (the search and the kind group cover it); there is no
`?` shortcut sheet; the scan snapshot is in-memory per process, so a restart re-scans. Each is a named follow-up, not a
claim.

Sources: [GitHub: managing branches](https://docs.github.com/en/pull-requests/how-tos/commit-changes/managing-branches-within-your-repository),
[GitHub: automatic branch deletion](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches),
[VS Code: branches and worktrees](https://code.visualstudio.com/docs/sourcecontrol/branches-worktrees),
[VS Code: agents in worktrees](https://code.visualstudio.com/docs/agents/run/worktrees),
[Docker: prune unused objects](https://docs.docker.com/engine/manage-resources/pruning/),
[`docker system prune`](https://docs.docker.com/reference/cli/docker/system/prune/),
[Linear: Triage](https://linear.app/docs/triage), [npkill](https://github.com/voidcosmos/npkill), and the Storage design (`docs/research/disk-usage-2026-12-07.md` in the
r83-disk helper's workspace, not on `main`).
Unverified: VS Code's exact Worktree Cleanup measurements (recall: the doc describes its flow and protections, not its
pixels), macOS Storage category contents, and Linear's current triage keys beyond the documented verbs.

## 10. The redesign from GitHub's branches page, compared with the panel that shipped (2026-12-08)

The owner: land the panel as it is, try a council redesign, then compare both, "which isn't bad either". The four rounds of
§9 pointed at the layout, not the polish, so this pass changed the layout only: the operations, previews, receipts,
person-only writes, URL fields and keys are untouched; the diff is `plugins/leftovers/src/ui/panel.ts` and its test.

**The need, asked neutrally** (ask-rephrased; the question and both answers verbatim in
[council-2026-12-08/](leftovers-panel-2026-12-07-refs/council-2026-12-08/)). Neither seat saw our screen. Flash named
Docker Desktop, GitHub Desktop and Linear; Sol named GitKraken, GitHub's branches page, Docker Desktop and Linear. Both
said the same three things: the name leads the row and one status sits beside it instead of a wall of equal columns,
the per-copy facts go into a drawer, and the row ends with one state-dependent verb. Sol's one idea we had already built
(the receipt bound to the copy's state, re-checked before it runs); Flash's (a shareable dry-run plan a second person
reviews) is recorded, not built.

**What was copied from GitHub's branches page** ([capture](leftovers-panel-2026-12-07-refs/ref-github-branches.png)):
a full-width search; one segmented filter with counts (Default / Active / Stale there, All / Holds work / In use /
Ignored files / Safe here); one titled section per state, each its own bordered card with its own column header
(Copy · Updated · Holds · Size · Action); the name as a tinted mono label (the branch chip) with a copy button beside it;
a thin bar under the size (GitHub's ahead/behind bars, scaled to the largest copy); one verb and `⋯` at the end of the row
(the trash icon and `⋯`); and the card's footer as the section's one bulk verb ("View more branches" there,
`Remove all 2 · 2.2 GiB…` in Safe to remove). Not copied: the left sidebar (a panel inside a dock has no room for it),
avatars, the pull-request column. Kept from the shipped panel: the selection bar, the receipt pane, the keys.

**Changed against the shipped panel**, all view-side:

1. The Reason column is gone: the section says the reason, and the row's Holds cell says what is at stake in words
   (`2 commits`, `1 ignored file`, `Used by node 4321`, `nothing`), a glyph beside it.
2. A row's own verb previews that copy alone (`AskedFor`, a panel message). In the shipped panel a row's Land with
   nothing open and another copy selected previewed the selection instead; the new test
   `a row's own verb previews that copy alone` fails on 43517277adc8 and passes here.
3. The drawer drops the path line it repeated, keeps headed tables for commits (Subject, Change, Updated, Lines, State)
   and ignored files (Path, Size, Flag), and offers the verbs the row has no room for (Abandon, with "Undo brings them
   back").
4. The phone keeps every fact on two lines (name and path; then holds, size, age) with the verb and its consequence on
   the right, and turns the segmented filter into a `Show` select beside Group and Sort, one row.
5. The two-instance test the panel lacked (writing plugins rule 7): a filter, a selection and an open row in one panel
   leave the other as it was.

**The council, scoring both side by side** against the same four references (GitHub branches, Docker prune, VS Code
worktrees, Apple Manage storage — the pictures in the refs folder, sent as pixels). Seats: DeepSeek 4.1 Flash on two
accounts through the seat script, GPT Sol through `codex exec -i`. A and B were shuffled each round
(r1 A = redesign, r2 A = shipped, r3 A = redesign). The Opus seat is the builder (this helper), so it judged nothing blind
and its score is listed apart. Every answer verbatim: [council-2026-12-08/](leftovers-panel-2026-12-07-refs/council-2026-12-08/).

| Round | What changed in the redesign before it                                                                                            | Redesign (mathias / alex / Sol) | Median  | Shipped (mathias / alex / Sol) | Median  | Would ship            |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------- | ------------------------------ | ------- | --------------------- |
| 1     | first build                                                                                                                       | 7 / 8 / 7                       | **7**   | 7.5 / 7 / 7.5                  | **7.5** | shipped 2, redesign 1 |
| 2     | the verb's consequence under it, Remove labelled on a phone, headed commit table, the path under the name, the phone filter wraps | 7.5 / 7.5 / 7.5                 | **7.5** | 7 / 7 / 7                      | **7**   | redesign 3            |
| 3     | full verbs (`Land`, not `Land…`), Rescan labelled, no repeated path in the drawer, the phone filter as one Show select            | 7.5 / 8 / 7.5                   | **7.5** | 6.5 / 7.5 / 7                  | **7**   | redesign 3            |
| —     | builder's own score (Opus 5.5, not blind)                                                                                         | 7.5                             |         | 6.5                            |         | redesign              |

Round 3, per axis (median of the three seats):

| Axis                                                       | Redesign | Shipped |
| ---------------------------------------------------------- | -------- | ------- |
| Layout                                                     | 8        | 8       |
| Density                                                    | 7        | 8.5     |
| Type                                                       | 7.5      | 8       |
| States (open row, unknown size, in use, reversible vs not) | 8.5      | 7       |
| Polish                                                     | 7.5      | 8       |
| Phone                                                      | 7.5      | 6.5     |
| Overall                                                    | **7.5**  | **7**   |

Captures, same fixture, dark, chrome-free (the panel's island in the scenes viewer, one row opened on a desktop):
shipped [1280](leftovers-panel-2026-12-07-refs/current-43517277-1280.png) and
[390](leftovers-panel-2026-12-07-refs/current-43517277-390.png); redesign round 3
[1280](leftovers-panel-2026-12-07-refs/redesign-1280.png) and [390](leftovers-panel-2026-12-07-refs/redesign-390.png)
(round 1: [1280](leftovers-panel-2026-12-07-refs/redesign-r1-1280.png), [390](leftovers-panel-2026-12-07-refs/redesign-r1-390.png)).

**Reading.** The shipped panel scores higher here (7 to 7.5) than in §9 (4.6 to 6), because it was judged beside an
alternative and with the reference pictures, not alone; the seats like its density and its single table. The redesign
wins on states and phone, loses on density, and every seat would ship it from round 2 on. Neither reaches 8. What the
seats still name for the redesign: one shared column header instead of one per section (two seats), tighter rows and
section gaps (two), and a visible preview step in the captures (two — the receipt exists, but no capture shows it,
on either side). For the shipped panel: the phone (filter clipped, small targets, metadata dropped) and the
reversible/irreversible distinction.

**Recommendation (this helper's):** the redesign, as a revision on top of the shipped line — it fixes a real row-verb
bug, adds the missing two-instance test, and the seats preferred it in the last two rounds — but neither is
council-approved at 8; the owner picks.

**Decision (owner, 2026-12-08): the redesign.** Before it lands, the three gaps the round-3 seats named were closed
without another round: one shared column header above every section's card instead of one per card; tighter rows
(44 px instead of 48, 6 px padding instead of 8, a 22 px name label, 6 px between a section's title and its card); and
the preview step captured, from a `leftovers.preview` fixture the panel scenes now carry: a row's Remove opens the
receipt naming what goes, the bytes it frees and the copy it skips because it holds work
([1280](leftovers-panel-2026-12-07-refs/redesign-preview-1280.png),
[390](leftovers-panel-2026-12-07-refs/redesign-preview-390.png)). The drawer's second-verb note no longer repeats the
verb. `redesign-{1280,390}.png` are retaken after these changes.
