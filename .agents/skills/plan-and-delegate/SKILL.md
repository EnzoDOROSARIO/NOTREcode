---
name: plan-and-delegate
description: Run large multi-agent work as a planner→executor pipeline — a read-only planner writes a mechanical plan under ~250 lines with failing-first tests and disjoint file chunks, a cheaper executor carries it out in its own jj workspace, and a lead lands the batch through one integrator and a fixed checklist. Use when the work spans more than three disjoint chunks, when several agents run in parallel against one repository, or when an overnight or quota-bound run must stay reviewable.
---

# Plan and delegate

Multi-agent work fails in two places: the plan leaves a decision to the executor, and the batch lands without one
consistent check. Everything below was learned from one night of ~187 commits and two audits of the result.

## When it is worth it

1. Four or more independent chunks with disjoint files: one planner, one executor per chunk, one lead.
2. Overnight or quota-bound runs where the expensive model plans and a cheap model executes.
3. Not for one file, one test or one review question: do it inline.

## 1. Planner (read-only, strongest model)

Read `AGENTS.md`, `PRINCIPLES.md` and the relevant plan first. The planner writes only its plan file: no jj writes, no
installs, no kills, no edits to the working copy. Base everything on `main@origin`; another session's uncommitted edits
in the shared working copy are not your code. Measure the root cause before planning it: commands and numbers in the
goal, not a guess.

The plan must make the executor's job mechanical. File layout: [references/planner-brief.md](references/planner-brief.md).

1. Goal and measured evidence in 3–5 lines.
2. Ordered steps; each names exact files (and symbol or line anchor), the exact change, and the command whose output says
   pass/fail. Many small steps beat one big one.
3. Every behavior change: the test that fails before and passes after, and how to show the "before" failure.
4. Files the executor must not touch (the other session's edits, other chunks' files, lead-owned docs).
5. Done criteria: exact commands and their expected output.
6. Traps found while planning (timeouts under load, `node --run` not `pnpm run`, the 2 s test timeout).
7. Chunks: split only when two executors can run without touching the same file; name which chunk goes to whom.
8. Every new operation states its authz model (exposure group, who may read or change which rows) and its denial test.

Keep it under ~250 lines. Reply with a short summary and the plan path.

## 2. Executors (cheap model)

Eleven hard rules, each carrying the audit defect that motivated it: [references/executor-brief.md](references/executor-brief.md).
Load them into every executor prompt; a rule the executor cannot read is a rule it will break on new code.

1. Follow the plan step by step. A wrong step or an unforeseen failure: record what you saw, skip it, continue with the
   next independent step. Never improvise a redesign.
2. One-file fixes are a different model tier than plan chunks: a small model stopped early on 5 of 7 chunks, and was
   fine on single-file work. Do not hand a cheap model a refactor it has already refused.
3. **Model tiers (owner, 2026-12-02).** Cheap models (DeepSeek V4.1 Flash through Vibe, OpenCode Go or Copilot) execute
   narrow, fully specified orders: about 73 % landed on the first try. Reconciliation is a stronger tier: a refused
   landing (conflicts, red gate, rebase onto a moved main) goes to the automatic fixer on Codex Terra, not back to a
   cheap model; that is where cheap models lost hours.
4. **Design and UX decisions get a Claude review (owner, 2026-12-02).** GPT models (Sol, Luna, Terra) are weak at UI
   design; DeepSeek V4.1 Flash is somewhat better but still below Claude models. A plan or order that changes the
   design (layout, styling, visual language) or makes a significant UX decision (a new flow, a new interaction model,
   moving where things live) is reviewed by a Claude model before dispatch, and its landed result gets a Claude review
   with desktop and phone screenshots. Small UI additions on existing patterns (a button, a field, a row) need none.
5. **Depth over breadth (owner, 2026-12-02).** Run few orders at a time and finish them well; do not open new batches
   while started ones are still landing or failing.

## 3. Workspaces (one per agent)

1. Fetch and create your own workspace on `main@origin` from the clean checkout designated for setup. Follow the
   [executor brief](references/executor-brief.md#workspace-and-base) for the exact commands; never target a live agent
   checkout, because jj can snapshot it while fetching or adding a workspace.
2. `pnpm install --offline --frozen-lockfile` inside the new workspace: packages that are new on main are not linked
   otherwise. Reinstall whenever the base moves.
3. Work only in your own directory, by absolute path.
4. **Never run a state-changing jj command (`new`, `edit`, `rebase`, `describe`, `squash`, `abandon`, `restore`) with
   your shell in another session's working copy.** One agent did, and moved that session's `@` and uncommitted work.
   `cd` into your workspace first, or pass `-R <your dir>`.
5. You may describe your own workspace commit. Never touch bookmarks, rebase another revision, push, `pkill` or
   `killall`.

## 4. Parallel batches: one integrator

When chunks touch the same plugin or shared files, the lead runs a single integrator over the whole batch, after every
chunk reports. Never let each executor merge its own copies of a shared file.

1. Regenerate generated output from its source; never hand-merge a generated file.
2. Keep both sides of a shared file when the sides are independent hunks; resolve only real edits.
3. Check `jj log -r 'conflicts()'` after any rebase or integration commit.

## 5. Landing

The lead runs one checklist per landing, not per commit: [references/landing-checklist.md](references/landing-checklist.md).
Focused tests first; the batch's full set once, before the push. Never push without authorization.

## Fleet lessons

Use [fleet-lead](../../../tooling/fleet-lead/README.md) with owner-supplied host configuration. Check disk as well as session
capacity, isolate failed landing batches, and supervise the fleet loop. Reclaim only confirmed orphaned session work after
a grace period; preserve dirty work for rescue before moving it to another host.

## 6. Audit every ~40 landed commits

A read-only audit by the strongest model over the landed range (`<base>::main@origin`), in its own workspace.

1. Grade sampled commits, name the top defects with `path:line`, and check rule by rule whether the brief was followed.
2. The finding that matters: executors follow a rule when it is named for the module they touch, and do not carry it to
   new code. Repeat the rule in the next brief; do not assume the previous brief taught it.
3. Fix the defects in a separate commit whose title says what class it fixes, with a regression test that can fail.

## 7. Quota

1. Keep the expensive planner lean: plan, do not implement.
2. Watch the month and week budget; when the executor's provider is near empty, switch to the next one before a chunk
   starts, not in the middle.
3. A chunk that cannot finish is handed back with its plan path and what stopped it, never silently abandoned.
4. Model tiers are interchangeable for plan chunks; quality of the plan decides the result.
5. Before calling a subagent provider unavailable, check DSH's `subagent-model-selection-settings.allowedModels` and add
   the route there: "not allowed for this Session" is that gate, not an outage.
6. Spread a batch over accounts: never start every helper on one subscription account. A batch on one account ends
   together when its window empties (it happened); give parallel helpers different accounts or providers up front.

## 8. Lander refusals (2026-12-04/05: 13 landings, 9 refusals)

1. Read the refusal's own assertion on the lander (`/tmp/land-git-gates/tests.log`) before guessing. Then run that
   one file on this Mac twice. Passes 2/2 → load flake, requeue once. Fails → real, fix it.
2. The lander is macOS; the test hosts are Linux. Font widths, `tar`, `pnpm` on `PATH` and bundle sizes differ: a
   narrow-layout check or a budget that passes on cachyos can fail on the lander. Set size budgets ~100 B above the
   measurement and say which machine measured it.
3. A test that reloads the page waits for the layout save first (`[data-wb-saved="true"]`); a test that needs a
   fresh install starts with no scripted model.
4. Stale generated output (transcripts, indexes, `plans/work/README.md` rows) is the commonest refusal: regenerate
   and re-run the doc tests before queueing.
5. Fix a stack-caused failure in the revision that caused it, unless another workspace builds on that revision:
   then a tip revision.

## 9. Long autonomous runs

1. Save each owner round as a brief file with its images before dispatching; a helper reads the brief, not the chat.
2. Rewriting a goal: keep every standing clause. Dropping "when the queue is empty, keep going" ended one night
   3.5 h early. A goal that should never end at an empty queue says so and completes only when the owner says stop.
3. The session caps live children at 12 (a running workflow's children count) and refuses spawns while this Mac's
   load exceeds 3 per core: kill a helper's local batch run on sight and point it at `remote-test.sh`.
   `node --run check` runs `vitest related`, which can spill into hundreds of files: helpers use single files.
4. Decide the small things yourself (signing-key storage, a self-hosted runner when hosted CI is blocked) and
   report them; ask only what inspection cannot answer.
5. Concurrent ref writers (a branch cleanup) can hold git's `packed-refs.lock`: check every `jj` exit before
   forgetting a workspace, or its unsaved description is lost.
6. Never run `jj op restore`, `jj op undo` or `jj undo` in a repository shared by several workspaces: the op log is
   shared, so it rewinds every agent's work since that operation (2026-12-05: a helper's restore rewound another
   workspace's describe and new). Undo your own change on single revisions instead (`jj abandon`, `jj restore
   --from`, `jj duplicate`, `jj rebase`), and recover a lost revision by id from `jj op log` / `jj evolog`.

## 10. Red main, helper workspaces, landing (2026-12-06)

1. **Known reds.** Before dispatching a batch, the lead runs the gates on `main@origin` and puts the failing tests (file,
   test, first assertion) in the brief as a known-reds list. A helper that hits one names it and moves on; it never
   spends its run fixing a red it did not cause.
2. **Red on main is fixed or quarantined the same day** (AGENTS.md). The lead owns it: a fix with a regression test,
   or a `tooling/quarantine/quarantine.json` entry with owner and plans/17 row. A known-reds list older than a day is
   a bug.
3. **Never clean a workspace whose helper may still be resumed.** `jj workspace forget` and removing its directory
   happen only when `list_agents` shows the helper inactive and its result is collected or abandoned on purpose; a
   resumed helper with a deleted workspace loses its uncommitted work and writes into nothing.
4. **Land from change ids, never bookmarks.** Name the revisions by change id in the landing order and the land
   command; bookmarks move under you (editor extensions, other workspaces) and point at the wrong commit.
5. **The relay never moves a landing branch.** The lander relay and its auto-fixer never push to, rebase or add to an
   `l-*` branch; on a refusal they message the lead with the failing assertion and stop. The lead fixes the stack and
   re-queues by change id (plans/09, 2026-12-06).
6. **Read every result when its notice arrives.** A child's or a workflow's completion notice carries its return value:
   read it in that turn and act on it (land, re-dispatch, record), never "later"; a finished workflow's results once sat
   unread for two hours. Every recap lists the unlanded tips (workspace, change id, what blocks each).
7. **A landed commit is never rewritten.** Never pass `--ignore-immutable`; a fix to something on `main@origin` is a new
   revision on top, even a one-line typo.
8. **Mark the plan row in the landing push.** The slice's own plan row and resume line say built (with the change id)
   in the same push that lands it; a row left `open` sends the next helper to build it again.
