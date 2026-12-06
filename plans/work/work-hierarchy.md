# Work hierarchy: initiatives, phases, plans, items, and a recap computed from what landed

Status: `DECIDED` 2026-12-06 for the rows in §2 (owner ask 2026-12-06; council of three providers converged at
8.5/10 each after three rounds). Slice 1 (§7) is the first build. Research, references and the council's answers
verbatim: [docs/research/work-hierarchy-2026-12-06.md](../../docs/research/work-hierarchy-2026-12-06.md).

Owner: "a thread could have tasks/todos (a checklist), the deepest layer; zooming out, the checklist belongs to a plan;
a plan to a phase; a phase in a work queue (better names welcome); plus goals. Many of each per layer. Then a work
recap or changelog is easy: check what landed, linked to a checklist item of a plan/phase/queue. Each layer can have
0/1/many backends: .md files, GitHub issues, or the plugin's own sqlite. I'd use .md files."

## 1. The model

```
Initiative ── Phase ── Plan ── Item            durable work, ids, stored in backends
                                 ▲
     thread todos (scratch) ─────┘ a todo may name the item it serves
     goal (a loop in a thread) ── names the node it serves
     done-when conditions ─────── on any node, the plans plugin's Condition
     landed revision ──────────── `Work-Item:` / `Work-Done:` trailers name items
```

1. **Initiative** (the owner's "work queue"; "queue" already names the integration queue and the agent's message
   queue): a long-lived outcome, many phases. Linear's initiative.
2. **Phase**: a stage of an initiative with an exit, many plans. Shape Up's cycle bet, Linear's milestone.
3. **Plan**: one markdown file with its checklist (the owner's plan file; Linear's project, Shape Up's pitch with
   scopes as its sections). The `plans` plugin runs a plan: `plans.start { stepsFrom: 'work', node }` turns its open
   items into steps, as `stepsFrom: 'todos'` does today (`plugins/plans/src/contracts.ts:324`). One concern, one
   system: a plan document and a plan run are the same plan, written and executed.
4. **Item**: one checklist line, the unit a landed revision completes. An item can take several threads; a thread
   can serve several items.
5. **Todos** stay the thread's scratch list (`plugins/agent-plan/src/contracts.ts:62`): written many times per turn,
   never a layer. A todo may carry `item: <id>` so the thread header and the recap show which item it serves.
6. **Goals** are not a layer: a goal is a loop in one thread (`plugins/goals/src/contracts.ts:136`) and gains an
   optional `node` it serves. A node's own "done when" reuses the plans plugin's `Condition` (`Checks`, `Judge`,
   `Approval`, `Event`); each result is stored with the revision it was checked at and the condition's hash, so an
   edited condition or a revert makes an earlier pass stale.
7. Many children per parent, and **one owning parent** per node: it places the node in counts and the changelog.
   Another parent may list it as a cross-link; cycles are refused.

## 2. Decisions

| #    | Decision                                                                                                                                                                                                                                                                                         | Status    | Why                                                                                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WH1  | Layers are Initiative › Phase › Plan › Item; thread todos are scratch, goals are loops, neither is a layer                                                                                                                                                                                       | DECIDED   | All three seats named the same four layers unprompted (round 1) and put standing objectives beside the tree, attachable anywhere                                         |
| WH2  | A new `work` plugin owns the tree index and the recap; backends are contributions to it                                                                                                                                                                                                          | DECIDED   | The backlog stays the SQLite backend and the GitHub/Linear path (it already has parent/children and tracker sync, `plugins/backlog/src/contracts.ts:80`); no second board |
| WH3  | Markdown is the default backend: files under `work.roots` (default `["plans"]`) whose front matter has `work: initiative \| phase \| plan`; other files are ignored                                                                                                                              | DECIDED   | The owner's preference; existing plans opt in by adding front matter, nothing is migrated in bulk                                                                         |
| WH4  | Ids: 8 characters of Crockford base32, `id:` in front matter for files, ` ^<id>` at the end of a checklist line (Obsidian's block-id syntax); assigned on first write by `work.ids` (preview unless `apply: true`), immutable through rewording and moves; written in chat as `w:<id>`             | DECIDED   | Short ids collide across parallel branches (all three seats, round 2); the line id is editable on a phone and Obsidian links to it                                        |
| WH5  | The owning parent is the child's front matter `parent:`; a parent file listing a child it does not own makes a cross-link; `work.check` reports both                                                                                                                                            | DECIDED   | One value, one place: a move is a one-line edit; multi-parent counting double counts (Opus, Flash round 2)                                                               |
| WH6  | One owning backend per node; the others mirror it read-only and show drift, never merge it                                                                                                                                                                                                       | DECIDED   | "Conflicts shown" with no owner never resolves (all three, round 2)                                                                                                      |
| WH7  | Evidence is a trailer on the landed revision: `Work-Item: <id>` contributes, `Work-Done: <id>` completes; one line per item; a squash unions them; the lander dedupes by (change id, item)                                                                                                       | DECIDED   | Trailers survive rebase and add up on squash; the trailer seam exists (`workspaces.integrate` `trailers`, `plugins/workspace-jj/src/contracts.ts:473`)                   |
| WH8  | A checkbox is a claim, never proof. Agents do not tick in their revision; after a landing batch the lander may write the ticks as one projection revision with `Work-Projection: ticks` (opt-in per project), which the recap skips                                                             | DECIDED   | Parallel ticks in one file conflict (Opus round 2); the projection revision would otherwise show as unattributed (round 3, all three)                                    |
| WH9  | The lander refuses an id unknown at the landing tip, unless the revision's own diff introduces it; it refuses duplicated ids; deleted ids stay reserved (tombstones from history)                                                                                                               | DECIDED   | Flash's id lifecycle (round 2) and Sol's created-and-deleted-in-one-batch case (round 3)                                                                                  |
| WH10 | Recap is a pure fold over main's whole link history up to `to`, read at the `from` and `to` tips; item states: `done`, `partial` (contributions, no `Work-Done`), `claimed` (ticked, no evidence), `removed`, `moved`; plus unattributed revisions                                               | DECIDED   | Folding the whole history gives a baseline on the first run and lets a revert inside the window cancel a link from before it (Opus, Sol round 3)                         |
| WH11 | Reverts cancel per item, in order: a revert names the reverted revision (jj/git's own line) and cancels its links; a partial revert names items with `Work-Revert: <id>`; a revert of a revert restores                                                                                         | DECIDED   | Sol round 1 and 2: undone work leaves the changelog, partial undo keeps the rest                                                                                          |
| WH12 | Placement: the owning parent at `to` wins; a node whose parent changed in the window reads "moved from …"; a cross-linked node takes its `audience` from its owning parent                                                                                                                     | DECIDED   | Opus and Flash round 3                                                                                                                                                   |
| WH13 | Output is byte-identical for the same inputs (hierarchy order, then id, then revision order); markdown nodes are read at the tip commits; backlog or GitHub nodes are frozen into a stored recap receipt, which later recaps read instead of live data                                         | DECIDED   | Determinism is the point of the ask; live metadata breaks replay (Sol, Flash round 2–3)                                                                                  |
| WH14 | The changelog is the recap filtered to `audience: user` (front matter on a plan, inherited by its items, an item may override with ` #user` / ` #internal`); the `changelog` skill writes the prose, the line set is the operation's                                                            | DECIDED   | Changesets' rule: data next to the work picks the lines, never commit prose                                                                                               |
| WH15 | Landed and closed are separate: `Work-Done` lands an item; its done-when conditions, when present, close it                                                                                                                                                                                      | DECIDED   | Sol round 2: an approval or event may close later                                                                                                                         |
| WH16 | The `Work-Item` trailers are stamped by a `work` contribution on `workspaces.snapshot` / `workspaces.integrate` from the thread's linked items, like the team plugin's `Maocode-Thread`; until then agents write them in `jj describe -m`                                                       | PREFERRED | Same seam as `plugins/team/src/commit-links.ts:14`; slice 3                                                                                                              |
| WH17 | Jira, Notion and Gitea backends come through the backlog's provider seam when a real project needs one                                                                                                                                                                                           | DEFERRED  | [dsh-gap](dsh-gap-2026-12-04.md) row 12; no project needs one today                                                                                                       |

## 3. Markdown format

```md
---
work: plan
id: k7f2m9qa
parent: ph3x8a1c        # owning phase
audience: user          # inherited by every item; omit for internal
---

# Files panel reads first

## Viewer
- [ ] Highlighted lines with numbers ^a1b2c3d4
- [x] Open at a line from any path ^e5f6g7h8 #internal
```

A phase lists its plans as links (`- [Files panel](files-panel.md)`); an initiative lists its phases. `work.check`
compares those lists with each child's `parent:`. A line with no ` ^id` is an item without an id until `work.ids`
assigns one; the recap counts it as "no id" and cannot link it.

## 4. Operations (every channel, from one declaration)

| Operation        | Kind     | What                                                                                                                                         |
| ---------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `work.tree`      | query    | The index: nodes, owning parents, cross-links, per-node `done/total`, backend and drift; filter by node, initiative, state                   |
| `work.get`       | query    | One node (`w:<id>`) with its items, linked threads, landed revisions, goals and condition results                                            |
| `work.check`     | query    | Lint: missing or duplicated ids, cycles, listing vs `parent:` mismatch, unknown parents, a trailer naming an unknown id                      |
| `work.ids`       | mutation | Assigns missing ids; a preview of each file's diff unless `apply: true` (golden rule 17); runs only when the user asked                     |
| `work.recap`     | query    | `{ from, to }` (revisions, tags or days): the fold of WH10–WH13 as data, with unattributed revisions; stores a receipt when backends are live |
| `work.changelog` | query    | The recap's `audience: user` lines grouped by initiative and plan; the `changelog` skill turns them into prose                               |
| `work.tick`      | mutation | Writes the projection revision of WH8 for a landed batch; preview unless `apply: true`; lander-only by default                              |

The recap reads trailers with `vcs.log` (`plugins/workspace-jj/src/vcs-contracts.ts:126`) and file contents at a tip
with `vcs.show`; no new VCS code.

## 5. Recap, step by step

1. Resolve `from` and `to` on main; refuse when `from` is not an ancestor of `to`.
2. Fold every revision reachable from `to` in topological order: collect `Work-Item`, `Work-Done`, `Work-Revert`,
   revert lines; skip `Work-Projection`; dedupe by (change id, item).
3. Build the tree at `from` and at `to` from the markdown read at each tip (plus receipts for other backends).
4. For each item, its state at `to` minus its state at `from`; a placement change is `moved`, a vanished node `removed`.
5. Revisions in `from..to` with no link and no projection trailer are `unattributed`, listed, never guessed.
6. Sort (hierarchy, id, revision); the same inputs give the same bytes.

## 6. UI

1. A **Work** panel (`multiple: true`): the outline from Linear's initiatives view, `n/m` beside each node as on
   GitHub sub-issues, rows at DSH density; an item row shows its threads and landed revisions as names with the id in
   the copy action. Selection and filters in the URL. Phone: drill down one layer per screen.
2. A **Recap** view in the same panel: window picker (since last tag, this week, custom), the sections of WH10, a
   Copy as changelog action.
3. The thread header shows the item a thread serves (from its todos or its start), one home for that fact.
4. Scenes and the two-panel independence test ship with the panel (writing plugins rule 7). The `replicate-best`
   visual council scores it before it lands.

## VISION lines (for the lead to add in §8)

1. ○ Work is a hierarchy of initiatives, phases, plans and checklist items, many per layer, stored as markdown files in the repository by default and also on the board, GitHub or Linear, each node owned by one backend and one parent. missing: all of it; the markdown parser and the recap fold come first.
2. ○ A recap or changelog of a window is computed from what landed: each landed revision names the checklist items it advanced or finished, and the same window always gives the same lines, with unattributed work listed instead of guessed. missing: the trailers, the lander's check and the recap operation.

## 7. Slices (failing-first tests)

| #  | Slice                                                                                                       | Tests that fail first                                                                                                                                                                                         |
| -- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `plugins/work`: pure markdown parser (front matter, `^id`, checkbox, `#user`), trailer parser, recap fold  | parse a plan with ids and states; a line without id; trailers incl. squash duplicates; item created in the revision that lands it; moved item; partial revert; item deleted at `to`; projection skipped; golden output byte-identical |
| 2  | `work.tree`, `work.get`, `work.check`, `work.recap`, `work.changelog` operations over `vcs.log` / `vcs.show` | a scratch jj repo with three landed revisions gives the golden recap through the CLI; `work.check` names a duplicated id                                                                                        |
| 3  | Trailer stamping (WH16) and lander validation (WH9) in `tooling/land` and the integrate contribution        | a revision naming an unknown id is refused; a squash keeps both items                                                                                                                                         |
| 4  | `work.ids`, `work.tick` with previews                                                                       | preview changes no file; apply writes only the missing ids                                                                                                                                                    |
| 5  | Backlog as a backend (`b:<id>` nodes), receipts for live backends                                           | a backlog item under a markdown phase shows in `work.tree`; a recap rerun after a backlog edit gives the same bytes                                                                                           |
| 6  | `todos.write` `item`, `goals.create` `node`, `plans.start { stepsFrom: 'work' }`                            | a todo naming an item shows in `work.get`; a plan run from a plan file has one step per open item                                                                                                             |
| 7  | Work panel and Recap view, scenes, desktop and phone sheets                                                 | two panels keep their own selection; keyboard-only walk                                                                                                                                                       |
| 8  | `changelog` and `work-recap` skills read `work.changelog` / `work.recap` first and fall back to today's gathering | skill text check in `tooling/agents-md`                                                                                                                                                                  |

Resume here: slice 1.
