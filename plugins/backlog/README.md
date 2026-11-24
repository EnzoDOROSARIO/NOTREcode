# @maocode/backlog

A board of work items shared by people and agents: items on configurable columns, claims so two agents never take the
same item, **item → thread + JJ workspace + agent run → review gate → done**, `b:<id>` references, receipts of what each
attempt spent, and two-way sync with GitHub issues (through `gh`) and Linear. Every behavior is a `backlog.*` operation,
so the web board, agents (tools), MCP clients and `mao` call the same thing.

![Board with an item in review (desktop)](../../apps/web/artifacts/backlog-desktop-03-in-review.png)

## What we took, and from where

Sources read: `~/dev/dshfiles/plugins/@dshfiles/backlog` (items, statuses, attention, refs, leases, GitHub/Linear
providers, sync engine), `~/.references/vibe-kanban` (`crates/db/src/models/task.rs`, task → attempt → review → merge),
`~/.references/paperclip` (`doc/`, `server/src/onboarding-assets/ceo/HEARTBEAT.md`, issue checkout routes) and
`~/.references/symphony/SPEC.md` (§5 WORKFLOW.md, §7–8 orchestration and reconciliation). Earlier rows in
[plans/15-inspiration.md](../../plans/15-inspiration.md) (VK1–VK4, PC1–PC3, SY1–SY4, GC1) are applied here.

| #   | Source      | Idea                                                                                    | Verdict  | How / why                                                                                                                                                                                  |
| --- | ----------- | --------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | dshfiles    | `b:<id>` short aliases (4–5 Crockford base32 chars with a letter), parsed in any text   | `ADOPT`  | Ported `backlog-reference.ts` + `short-alias.ts` to [src/refs.ts](src/refs.ts) (no legacy numeric ids: maocode never had them).                                                            |
| 2   | dshfiles    | A `b:` ref in a thread links the item and moves it to doing                             | `ADOPT`  | An `observe` on `messages.send`; both halves switchable (`refs.link`, `refs.moveToDoing`).                                                                                                 |
| 3   | dshfiles    | Fixed statuses `inbox/todo/doing/done/dropped`                                          | `ADAPT`  | Columns are config (`columns`); each has a **category** the lifecycle targets, so renaming or splitting a column never breaks a start or a review. A `review` category is added.           |
| 4   | dshfiles    | Priority `none/urgent/high/medium/low`, tags, parent/child, attention flags             | `ADOPT`  | Same vocabulary; attention gains `review` (a run is held) and `tracker` (the tracker disagrees).                                                                                           |
| 5   | dshfiles    | Capture grammar (`bug:`, `!1`, `#tag` from free text), freshness, triage, peers, Notion | `REJECT` | Not needed for a first board; each is a separate plugin on these operations later (no fork needed: `backlog.create` is the seam).                                                          |
| 6   | dshfiles    | Leases swept by a background job                                                        | `ADAPT`  | Claims with `until`; `backlog.reconcile` releases expired ones, and renews the lease of an item whose run is still active.                                                                 |
| 7   | Vibe Kanban | Task → attempt (agent run in its own worktree) → review → merge → done                  | `ADAPT`  | `backlog.start` = claim + `threads.create` + `workspaces.create` (workspace-jj) + prompt + `agent.run`. Several attempts per item are links (`relation: attempt`), no attempt table (VK1). |
| 8   | Vibe Kanban | Merging moves the task to Done                                                          | `ADAPT`  | Accepting the review (with `integrate` when asked) moves the item to done through an `observe` on `reviews.accept` (VK3).                                                                  |
| 9   | Vibe Kanban | The board is the product's center                                                       | `REJECT` | The board is one view (a sidebar "Board" button opening an overlay); threads stay the center (VK4).                                                                                        |
| 10  | Paperclip   | Atomic checkout; a 409 means "someone else has it — never retry"                        | `ADOPT`  | `ClaimConflict` (claims are serialized), whose hint says not to retry; `backlog.start` claims before creating anything.                                                                    |
| 11  | Paperclip   | Assignment to agents or people in one picker                                            | `ADOPT`  | `assignee` and claim holders are participants `{ id, kind }` (MU1).                                                                                                                        |
| 12  | Paperclip   | Per-task budget; spend shown on the task                                                | `ADAPT`  | `budgetMicros` becomes a `budgets.set` thread budget at start (when budgets is loaded); receipts from `usage.report` per attempt, summed on the item (PC1).                                |
| 13  | Paperclip   | Governance: an agent cannot mark work done; review/approval stages                      | `ADAPT`  | Only a person (or an accepted review) moves an item to a done column; review stages are the reviews plugin (PC2), not a second approval system.                                            |
| 14  | Paperclip   | Heartbeats: agents wake on a timer to pick work                                         | `ADAPT`  | `pollMinutes` runs `backlog.reconcile` through the kernel as an automation; picking work is `backlog.list ready: true` + `backlog.start` (PC3). Off by default.                            |
| 15  | Paperclip   | Org chart, CEO agent, company goals                                                     | `REJECT` | A second hierarchy beside participants (PC4). Goals are parent items.                                                                                                                      |
| 16  | Symphony    | Issue-driven runs: the tracker issue is the prompt                                      | `ADOPT`  | A synced issue is an item; `backlog.start` renders it as the prompt.                                                                                                                       |
| 17  | Symphony    | `WORKFLOW.md`: front matter + prompt template, versioned with the code                  | `ADAPT`  | When the project has a `WORKFLOW.md`, its body is the prompt template (`{{ref}}`, `{{title}}`, `{{body}}`, `{{tags}}`, `{{comments}}`). Front matter is ignored for now (SY1).             |
| 18  | Symphony    | Reconciliation each tick; a run ends at a handoff state (Human Review), never Done      | `ADOPT`  | Item runs always end in a review gate (a `finalize` on `reviews.mode`); reconcile moves an ungated completed run to review and flags failed runs; the sync **never marks done** (SY2/SY3). |
| 19  | Symphony    | No database; the tracker is the recovery source                                         | `REJECT` | Durable by construction: our SQLite is the authority for the board; the tracker is the authority for its issue text (SY4).                                                                 |
| 20  | Symphony    | Stall detection, retries with backoff, workspace cleanup of terminal issues             | `REJECT` | Runs already own stalls (leases, recovery) and retries (`runs.retry`); workspace removal stays an explicit `workspaces.remove`.                                                            |

## Lifecycle

```
todo ──backlog.start──▶ doing ──run stops──▶ review ──accept──▶ done
  ▲                       │  (reviews gate)     │
  │                       │                     ├─request changes──▶ doing
  └── run failed (flag) ◀─┘                     └─reject (flag) ────▶ todo
```

1. `backlog.start { id, agent?, model?, project?, instructions?, wait? }` claims the item for the agent (one winner under
   concurrency), creates a thread titled `b:<id> <title>`, a JJ workspace when workspace-jj is loaded and there is a
   project (`project`, else the caller's project scope, which the board and `mao` carry), posts the prompt, runs
   `agent.run`, links thread/workspace/run as attempts and moves the item to doing. A workspace that workspace-jj's
   `autoWorkspace` already made for the new thread is the attempt's (linked, not created twice). Every tool call of the
   attempt, and the AGENTS.md its prompt reads, resolve inside that workspace (`workspace.root` per thread).
2. The reviews plugin decides the gate through `reviews.mode` (a seam this plugin added: its default impl is the old
   rule chain). The backlog raises `off` to `reviewMode` (default `human`) for item attempt threads only.
3. `reviews.open` → item to review, attention `review`, receipt recorded. `reviews.accept` → done, claim released;
   with `doneWhen: integrated`, done only once the attempt workspace is on its base (the integration `reviews.accept`
   ran, else `workspaces.integrate` as the accepting person), otherwise the item stays in review, attention `blocked`,
   with the reason and what to run.
   `reviews.requestChanges` → doing. `reviews.reject` → todo, attention `blocked` with the reason.
4. `backlog.reconcile` handles what no event announces: a run that completed ungated (→ review), failed or was cancelled
   (→ todo, flagged, unclaimed), an attempt whose run was never recorded (`RunNotFound`: the process that started it
   ended first; → todo, flagged, unclaimed), expired claims (released), then every tracker source.
5. A review opened on the thread of a done or dropped item (a timer woke it) is linked and noted in the activity; the
   item stays where it is until a person moves it back.
6. `workspaces.integrate` on an item's attempt thread gets `description: b:<id> <title>` (a `prepare` contribution),
   so a revision without a description never becomes the new base as `(no description set)`.

A person can still move an item anywhere (`backlog.move`), except to done while its review is pending: that move is
refused with a hint, or, with `acceptReview: true`, accepts the review (`reviews.accept`, people only) and returns the
item the accept moved. Moving to done by hand after an accepted review needs no integration: it is the escape hatch
for `doneWhen: integrated`.

The done rule has one **attributed branch**, `backlog.done` (internal: not a tool, an MCP tool, a `mao` command or a
palette action): a plugin that verified the work moves the item to a done column **for the person accountable for it**.
The activity entry keeps the real actor, that person as `onBehalfOf`, and the reason
(`verified task b:<id>`), and reads `todo → done on behalf of alice: verified task b:k3f9` on a board. The "only a person
marks done" rule holds through `onBehalfOf`: an agent (or any non-`human` kind) named there is refused
`TransitionRefused`, and a pending review still has to be decided first. `@maocode/task-collab` is the one caller today
(`doneWhen: verified` after a passing verification); the plain `backlog.move` rule is unchanged.

## Tracker sync

Sources are config (`sources: [{ id, kind, … }]`); `kind` selects the impl of the internal `backlog.tracker.fetch` and
`backlog.tracker.push` operations (`matchKey`), so a Jira plugin adds `contribute(backlogTrackerFetch).impl({ match: { keys: ['jira'] } })`
without touching this one.

| Kind     | Transport                                                                             | Config                                                                   |
| -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `github` | the official `gh` CLI (`issue list/comment/close/reopen`), the user's own login       | `repo: owner/name`, optional `command` (absolute `gh`), `args`, `labels` |
| `linear` | GraphQL over `HttpClient`; the token is `secret:ALIAS`, resolved server-side per call | `team: ENG`, `token: secret:LINEAR`, optional `endpoint`, `labels`       |

`backlog.sync` pushes first (local comments, a close when the item is in a done/dropped column, a reopen when a person
moved a closed one back), then pulls: new open issues become items in the first column, remote comments are mirrored,
remote text edits apply unless the item was edited here too (then flagged). A remote **close, reopen or deletion is only
flagged** (`attention: tracker`, with what to do); a person answers by moving the item, and the next sync pushes that.

## Configuration (`plugins.builtin.backlog.config`)

| Key              | Default                                   | Meaning                                                                                                 |
| ---------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `columns`        | inbox, todo, doing, review, done, dropped | Board columns with a category; todo, doing, review and done are required.                               |
| `leaseMinutes`   | 120                                       | Claim length without renewal.                                                                           |
| `reviewMode`     | `human`                                   | Gate for item runs no other rule gates; `off` lets them complete (reconcile then moves them to review). |
| `doneWhen`       | `accepted`                                | `integrated`: an accept moves the item to done only after its workspace integrates; else it is flagged. |
| `promptTemplate` | built in                                  | Used when the project has no `WORKFLOW.md`.                                                             |
| `refs`           | `{ link: true, moveToDoing: true }`       | What a `b:<id>` in a thread message does.                                                               |
| `sources`        | none                                      | Trackers; configuring one also turns the plugin on.                                                     |
| `pollMinutes`    | off                                       | Scheduled `backlog.reconcile` (tracker API quota and machine time).                                     |

The built-in is **off by default** (its setup migrates SQLite tables), like the prompt library: `mao plugins enable
backlog`, `mao config set backlog.enabled true`, the board's "Turn on" button, or a `sources` entry turns it on.

## Channels

One `exposeTools` declaration makes `backlog.list/get/create/update/move/comment/claim/release/start/reconcile/sync/sources`
agent tools and MCP tools, and `backlog.remove` a destructive one (needs `confirm: true`). The web runtime serves them to
clients ([packages/runtime/src/exposure.ts](../../packages/runtime/src/exposure.ts)); `backlog.tracker.*` and
`backlog.done` stay internal (the done rule's attributed branch is called by a plugin, never by an agent directly).
The web board is [apps/web/src/web/views/backlog.ts](../../apps/web/src/web/views/backlog.ts) (declaration, launcher,
watch subscription) and [backlog-body.ts](../../apps/web/src/web/views/backlog-body.ts) (lazy: update and view): columns,
drag a card or focus it and press ← / →, an item sheet with status, links, spend, comments and activity, "Start agent"
and "Reconcile". `backlog.watch` starts with `Subscribed` so a reader never misses a change between its read and its
subscription.

## Proof

| Claim                                                                                                                                                                                                             | Check                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| start → review → accept → done with links, receipt, claim released; prompt is the item                                                                                                                            | [test/backlog.test.ts](test/backlog.test.ts) `lifecycle`                                                                                      |
| reject → todo flagged; ungated run → reconcile moves to review (idempotent), never to done                                                                                                                        | same file                                                                                                                                     |
| claim conflict (sequential and concurrent), holder renew, release rules, start refused                                                                                                                            | same file `claims`                                                                                                                            |
| `b:` parsing and minting; refs in messages link + move; agents cannot mark done                                                                                                                                   | same file                                                                                                                                     |
| Attempt tools (fs.write, fs.applyPatch, shell.run) and its AGENTS.md resolve in the attempt workspace, with `project`, from the caller's scope, and with autoWorkspace on; same for a plain auto-workspace thread | same file `attempt workspace` (real `jj`; the four placement tests failed before the fix); a non-JJ caller project runs in place and says why |
| Done with a pending review refused with a hint; `acceptReview` accepts once; `doneWhen: integrated` lands on main or flags                                                                                        | same file `done governance`                                                                                                                   |
| An attributed done (`backlog.done`) records the real actor, `onBehalfOf` and the reason, and refuses an agent standing in for itself                                                                              | same file `done governance`                                                                                                                   |
| GitHub two-way sync against a fake `gh`, remote close flagged not applied, reopen push, deletion                                                                                                                  | [test/github-sync.system.test.ts](test/github-sync.system.test.ts) with [fixtures/fake-gh.mjs](test/fixtures/fake-gh.mjs)                     |
| Linear import/close with the secret resolved server-side; missing resolver reports the fix                                                                                                                        | [test/linear-sync.test.ts](test/linear-sync.test.ts) (in-process GraphQL endpoint)                                                            |
| Web board: turn on, add, keyboard move, comment, start → review, drag/select done → confirm accepting the review → done (desktop + phone)                                                                         | [apps/web/test/backlog.system.test.ts](../../apps/web/test/backlog.system.test.ts), screenshots `apps/web/artifacts/backlog-*.png`            |

Breaking the review-mode finalize, the claim check or the "never mark done" rule fails 5 of these tests.

## Limits

1. Board reads load every item (bounded by `limit`, max 1000): fine for a personal board, not for 100k items.
2. GitHub sync reads at most 500 issues per source per pass and does not map labels back or sync assignees.
3. `WORKFLOW.md` front matter (tracker, hooks, agent) is not read yet.
