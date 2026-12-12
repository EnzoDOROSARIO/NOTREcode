# The landing board: every project and what to land, 2026-12-06

Owner, round 50: "do we have a panel like DSH's Workspaces (every project, every thread workspace with its pending
revisions, how far behind main, Ready to land / Stale / Blocked / Needs you counts, Land / Land all, per-project Auto
toggle)? We should. Not exactly the same, but I need an easy way to see all my projects and what I need to land.
Collapsible project tables so I don't scroll forever."

## What main had

1. `plugins/workspace-jj/src/ui/workspaces.ts` (688 lines on main): one flat list of every workspace, VS Code Source
   Control style — title, `project · jj · base · N above`, Changes and revisions inline, Integrate, Diff, `⋯`. No
   project grouping, no state, no behind count, no batch landing, `multiple: false`.
2. `plugins/workspace-jj/src/contracts.ts:292` `workspaces.list` and `:343` `workspaces.status` (per-workspace
   status); `:453` `workspaces.integrate` (the one landing path).
3. `plugins/integration-queue` — a merge queue (enqueue, batch, bisect), no auto-land; `grep auto-land` found nothing.
4. `plugins/reviews` — the `review` panel kind (`params: ['threadId']`) the rows now link to.
5. No ready-work view: nothing classified a workspace as ready, stale, blocked or waiting on the person.

## References

1. **DSH Workspaces** (`~/dev/dshfiles/plugins/@dshfiles/jj-integration/src/panel.tsx`, `thread-integration-state.ts`,
   `locales.ts`; screenshot `docs/screenshots/thread-workspaces-panel.png`): state groups (Conflicts, Ready, Stale,
   Blocked, Landing, Done), a repository header inside each group with an Auto switch, a filter track with counts that
   hides zero filters (A2 #38), a Ready banner with Land all, a row grid (select · thread · activity · pending/behind ·
   status + blocker · Land / details / `⋯`). One classifier (`assess`) feeds rows, counts and the batch so they cannot
   drift; stale = described work the bookmark moved past and nobody touched for N days.
2. **GitHub pull request list and merge box** _(recall)_: the reason next to the merge action (conflicts, checks), one
   primary verb.
3. **Graphite PR inbox** _(recall)_: exception-first sections ordered by what needs you.
4. **Linear list views** _(recall)_: collapsible groups whose header carries the name, the count and one action.

| Element              | Best at                    | Main had           | Verdict                                                                                        |
| -------------------- | -------------------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| Grouping             | Linear (collapse), DSH     | flat list          | adapt: group by **project** (the owner's words), not by state; state is the filter             |
| Group header         | Linear + DSH repo header   | —                  | copy: chevron, name, counts with glyphs, zero not drawn, Land all ready (N), Auto              |
| One classifier       | DSH `assess`               | —                  | copy as `LandingModel` behind `workspaces.landing`, an operation (golden rule 12)              |
| States               | DSH                        | —                  | copy needs-you / ready / blocked / stale / clean; conflicts fold into blocked with a reason    |
| Filters with counts  | DSH track                  | —                  | copy, zero hidden, All last, per panel in the URL                                              |
| Row                  | DSH grid, GitHub merge box | Source Control row | copy the grid; reason under the state; title links the thread; Review link; Land on ready only |
| Land all             | DSH Ready banner           | —                  | adapt: per project header, previews then confirms, lands one after the other                   |
| Selection checkboxes | DSH                        | —                  | skip for now: Land all + per-row Land cover the need; noted below                              |
| Inline Changes list  | VS Code                    | yes                | moved under `⋯` › Show diff and the Review link: one home per fact                             |

## ask-rephrased, round 1 (neutral need, no notrecode named), verbatim

Prompt: a developer runs many agents across 5–15 projects, 0–40 workspaces each; per workspace title, links,
pending commits, behind main, conflicts, checks, running, waiting on a question; per project auto-land. Which products,
what to copy, how to make it good, one idea we would not think of.

### GPT 6.2 Sol (codex exec, read-only)

> **Three products to borrow from**
>
> 1. **Graphite PR Inbox** is the closest match for triage across repositories. Copy named queues for work that needs attention, repository filters, and rows that open straight into review. Skip stack graphs in the overview.
> 2. **Linear issue lists** make dense work easy to scan. Copy collapsible groups with counts in their headers, compact rows, quick filters, and keyboard navigation. Group by project here. Skip estimates, assignees, and priority fields.
> 3. **GitHub's PR merge box and merge queue** make merge eligibility understandable. Copy the check and conflict reasons beside the merge action, and revalidate each item as main advances. Skip merge-method menus and the full PR page inside the dashboard.
>
> **Build it in this order**
>
> 1. **Define readiness.** Ready means pending commits, passed checks, no conflicts, a stopped agent, and no open question. Put questions first and display every known blocker. Use behind-main count for drift. Idle age needs a last-activity timestamp.
> 2. **Start with the project index.** Show `Needs answer`, `Ready`, `Blocked`, and `Stale` counts per project. Each count filters the rows. Sort projects with unanswered questions first, then projects with ready work. At 1280 px, put the index beside one selected project. At 390 px, tap into that project and stack its rows.
> 3. **Give each row a reason and a next action.** Show conversation title, status and reason, pending commits, and commits behind main. Provide `Answer` or `Conversation`, `Review`, and `Land` when eligible. Keep the project's `Land all 6 ready` button and auto-land switch in its header.
> 4. **Keep consent tied to the work.** One click authorizes the displayed revision or batch. Recheck eligibility before each merge and show any skipped items with reasons. The project switch enables automatic execution of human-approved revisions when they become ready. A changed revision needs fresh approval.
> 5. **Test at full scale.** Populate 15 projects with up to 40 workspaces each. Time finding a question, explaining a blocker, and landing one item or a batch. Run those tasks keyboard-only and at phone width. Use 44 px touch targets, visible focus, and predictable focus after a row disappears.
>
> **One extra idea**
>
> Give each project a **Since you last looked** view. Show `2 new questions · 3 newly ready · 1 newly blocked` from the last visit. After an interruption, the developer can go straight to decisions that changed.

### Claude Opus 5.5 (claude -p)

> **A. Products** (from memory, not checked live)
>
> 1. **Graphite PR inbox**: closest fit. It groups PRs into sections by state ("Needs your review", "Approved", "Merging", "Waiting") across repos, and has a merge queue. Same problem, done well.
> 2. **Linear**: best keyboard model and grouping. Group by status, sub-group by project, collapse groups, number counts on each group, and a phone layout that works.
> 3. **Superhuman Split Inbox**: tabs split by type, each with its own count, and a "done means gone" habit. Good model for "needs my answer".
>
> **B. Copy / skip**
>
> 1. Graphite — Copy: sections by state, not by project. Order: **Needs you → Ready → Blocked → Stale → Running**. Each row shows CI and conflict icons, plus a link to the review. Skip: stacked-PR tree view.
> 2. Linear — Copy: group header = name + count + one action ("Land 4 ready"). Rows collapse per project inside each state. Keys: `j/k` move, `x` select, `l` land, `o` open conversation, `r` open review, `/` filter. A `Cmd-K` menu runs every action. Copy: filters kept in the URL (project, state). Skip: custom fields and a view builder.
> 3. Superhuman — Copy: state tabs with counts on the phone (`Needs you 3 · Ready 7 · Blocked 2`). Swipe right = land, at full 44 px height. Undo toast for 5 s. Skip: snooze and reminders.
>
> **Row anatomy**, one line on desktop, two on the phone:
> `[state glyph] title · project · 3 commits · ↓12 behind · ✓checks/✗ · ⚠conflict · idle 2h | [Land]`
> The blocker reason goes in plain words: "conflict in 2 files", "checks failed", "behind 40".
>
> **C. Recipe**
>
> 1. Give each workspace exactly one state, with a fixed order of precedence: question > conflict > checks failed > stale > running > ready.
> 2. Pick stale thresholds as numbers: behind ≥ N commits or idle ≥ T. Show the number on the row, not only a red mark.
> 3. Summary strip at the top: one count per state across all projects. Clicking a count filters the list.
> 4. Put the action on the group. "Land all ready" opens a confirm sheet that lists every item. Merging stays human.
> 5. Auto-land toggle sits in the project header with a clear on/off label. Auto-land skips anything not in Ready.
> 6. Show only exceptions. Collapse Running by default, and hide projects with zero items.
> 7. Keyboard: focus ring, roving tabindex, `aria-live` count updates.
> 8. Phone: state tabs replace sections. Project becomes a chip filter.
> 9. Update live. Removing a row after landing must not move the focus.
>
> **D. Unthought idea** — **Landing-order hint.** In a project with several Ready items, guess which ones touch the same files. Suggest the order with fewest rebases. After each landing, re-check the others' "behind / conflict" state.

### DeepSeek 4.1 Flash (briefs/flash-seat.sh, OpenCode Go)

> 1. **Products to adapt** — **GitHub Pull Requests / Merge Queue** (checks, conflicts, stale-behind counts, merge/auto-merge, merge queue); **Graphite** (best triage inbox, dense status, keyboard-first); **Linear** (cross-project grouped lists, saved views, compact filters, keyboard and mobile); **Renovate Dependency Dashboard** (grouped by repo, checkboxes, "merge all", per-repo auto-merge toggle).
> 2. **What to copy / skip** — GitHub: row anatomy (title/link, project/branch, pending commits, behind-main count, checks, conflicts, merge/auto-merge), per-repo grouping and counts; skip comments, reviews, social noise. Graphite: exception-first inbox, status pills, J/K, command menu, "ready to merge" grouping; skip stacked diffs. Linear: collapsible project sections, saved views (**Needs me**, **Ready**, **Stale**, **Blocked**), compact filter bar, responsive card rows, shortcuts; skip PM/cycle features. Renovate: per-project dashboard, checkboxes, "merge all ready", auto-merge toggle with counts.
>    **Row anatomy:** project badge; conversation title/link; review link; pending commits; behind-main; chips for conflict/check/running/waiting; primary **Land**; overflow **Answer / Open review / Snooze**. **Project header counts:** ready, needs answer, blocked, stale, running. **Bulk:** select ready → preview → land; confirm/undo. Auto-land is explicit per-project opt-in, default off.
> 3. **Make it good** — model states/blockers first; default to exception views; group by project, collapsible, counts visible; one primary action per row, secondary in overflow; bulk lands with preview/confirm/undo; desktop dense table, mobile cards, 44 px, no horizontal scroll; J/K, Enter, L, A, /, Esc; real-time updates, loading/empty/error states, virtualize at 15×40.
> 4. **Idea** — a cross-project **"Answer Inbox"**: every agent waiting on a question becomes one prioritized queue, answering inline resumes the agent.

## Decisions folded in

1. Group by project (owner's words, Sol, Flash, DSH repo headers) — Opus's "sections by state" is the filter instead.
   All four agree: counts in the header, a zero not drawn, one Land all action on the group, a confirm that lists every
   item, reasons in plain words, one state per row with fixed precedence.
2. Precedence (Opus C1, DSH): folder gone → nothing to land → question / approval → conflict → working → missing
   description → stale → ready. Projects that wait on the person sort first, then those with work to land (Sol 2).
3. Auto-land per project: owner's lead decided real behaviour, off by default, through the same `workspaces.integrate`
   path, never on failed or absent checks, with an Activity entry and an undo hint (separate revision).
4. Dropped for now, noted: row checkboxes (DSH, Renovate), j/k keys (Opus, Flash), "since you last looked" (Sol),
   landing-order hint (Opus), Answer inbox (Flash — the Inbox panel already holds questions).

## Visual council

Captures: `apps/web/artifacts/r50-land/after-{1280,390}.png` (real app, two jj projects, six workspaces, scripted
model) against DSH's own screenshots (`dsh-1280.png` from `jj-integration/docs/screenshots/thread-workspaces-panel.png`,
`dsh-390.png` from `docs/ade-ux/phase6/after/07-land-phone.png`); the live DSH GUI answered 401, so no fresh capture.
Contact sheets main | after | DSH: `sheet-1280.png`, `sheet-390.png`. Blind: ours was `b-1280` and `a-390`.

Round 1 (2026-12-07 00:05), overall score of our side:

| Seat                                      | 1280 | 390 | What it asked of ours                                                                    |
| ----------------------------------------- | ---: | --: | ---------------------------------------------------------------------------------------- |
| GPT 6.2 Sol (codex exec, images attached) |    9 |   8 | —                                                                                        |
| DeepSeek 4.1 Flash (OpenCode Go, images)  |    9 |   8 | —                                                                                        |
| Claude Opus 5.5 (claude -p, Read)         |    8 |   7 | the phone's Refresh sits alone on its own row; no stale, blocked or behind row was shown |
| **Median**                                |    9 |   8 |                                                                                          |

Fixed after round 1: Refresh moved to the end of the filter row (no orphan row at 390); a failed read gets a Retry.
Left, with reason: the real-app capture shows needs-you, ready and nothing-to-land only — a stale row needs a week-old
revision and a blocked one a conflict or a running agent, which the scene `workspace-jj-populated` (`ui/scenes.ts`)
carries instead. The DSH phone reference is its Land menu, a weak pair: all three seats said so.
