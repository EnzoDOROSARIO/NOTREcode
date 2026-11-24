# 15 — Inspiration: what to take from the projects watchtower watches

Date 2026-11-24. Companion to [COMPARISON.md](../COMPARISON.md) (what each project has) and [14-gap-audit.md](14-gap-audit.md) (what maocode lacks). This file says which of their ideas fit maocode, and how.

Every row is a recommendation (`CANDIDATE` in the plans legend), not a decision, until the user accepts it.

**Sources.** Real code and docs read for: Paperclip (`docs/agents-runtime.md`, `docs/guides/execution-policy.md`, `docs/guides/board-operator/{costs-and-budgets,delegation}.md`, `ROADMAP.md`), Gas City (`docs/getting-started/how-gas-city-works.md`, `docs/guides/understanding-{formulas,packs}.md`, `docs/reference/events.md`), Paseo (`docs/{product,architecture,connected-hosts,agent-lifecycle,plugins}.md`), cmux (`README.md`, `docs/agent-{hooks,messages,recovery}.md`), pi (`packages/{durable,codemode,chord,env}/README.md`), Happier (`README.md`, `docs/{encryption,pending-delivery}.md`), Vibe Kanban (`docs/{issue-management.mdx,core-features/*,workspaces/changes.mdx}`), Orca (`README.md`, `docs/site/content/docs/cli/orchestration.mdx`), Paradev (`README.md`, `apps/docs/content/docs/{superset-model,keep-agents-running,tasks}.mdx`), Symphony (`SPEC.md` §1–2), Multica (`README.md`, `VISION.md`), Emdash (`README.md`, `docs/adr`), Temporal Agent Kit (`README.md`, `docs/design`), Goose (`README.md`, guides list), rat-stack, Mischief, peons, Rat King (`README.md`, `VISION.md`), joelclaw (`SYSTEM.md`, `BRAIN.md`, `docs/inngest-functions.md`) and the article [The memory system that watches itself](https://joelclaw.com/memory-that-watches-itself). Closed products from their public docs: [Conductor](https://www.conductor.build/docs), [Cursor cloud agents](https://cursor.com/docs/cloud-agent), [Zed agent panel](https://zed.dev/docs/ai/agent-panel), [Factory](https://docs.factory.com/llms.txt). Checkouts live in `~/.references/<name>`.

## Tags

| Tag      | Meaning                                                                               |
| -------- | ------------------------------------------------------------------------------------- |
| `ADOPT`  | Take the idea as is, on an existing operation or plugin seam.                         |
| `ADAPT`  | Take the intent, reshape it to maocode's contracts (operations, runs, participants).  |
| `REJECT` | Does not fit: a second concept for something we have, bloat, or a principle conflict. |

## The coherence filter

The user wants one coherent product, not a collage. An idea passes only if all four hold; the reason column cites the one it hinges on.

1. **No parallel concept.** It lands on what exists (operation, thread, run, participant, workspace, pack, event, inbox) or replaces it; never a second word for the same fact (PRINCIPLES "State is explicit": one source of truth per fact).
2. **A seam, not a feature.** It is a contribution or an operation other plugins can replace (axiom 1–2, "Mechanism over policy").
3. **Free when unused** (axiom 5, "Pay only for what you use").
4. **On every channel** from one declaration (golden rule 3).

Paseo's product doc says it best: "Every addition also has a lasting cost … the preference is for a small number of well-shaped capabilities that work together."

---

## Orchestrators

### Paperclip — "If OpenClaw is an employee, Paperclip is the company"

| #   | Idea                                                                                                                                                                                                 | Tag      | Why                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PC1 | Budgets per company/agent/month: 80 % soft alert ("focus on critical tasks"), 100 % hard stop that auto-pauses the agent; resume by raising the budget.                                              | `ADAPT`  | Built: [`plugins/budgets`](../plugins/budgets/README.md), an `admit` on `models.invoke`, `agent.run`, `code.run` and `triggers.admit` over running totals projected from `usage.record`; thresholds and actions are fields of each budget ("Mechanism over policy"). Covers R5 except CPU/disk/concurrency. |
| PC2 | Execution policy on a task: ordered `review` then `approval` stages, participants agent or user, the executor excluded, every decision in an audit table; "comment required" is a runtime invariant. | `ADAPT`  | A `finalize` on the operation that completes a work item; stages are `runs` approvals, decisions are receipts ("Every side effect is accountable"). No second approval system.                                                                                                                              |
| PC3 | Heartbeats: an agent wakes on timer, assignment, on-demand or automation; wakeups for a running agent coalesce instead of starting duplicates.                                                       | `ADAPT`  | A wake is an automation trigger that calls `runs.start` with an idempotency key (D16); coalescing is dedup. Keep the mechanism, drop the word "heartbeat".                                                                                                                                                  |
| PC4 | Org chart, CEO agent, hire requests, "manage business goals, not pull requests".                                                                                                                     | `REJECT` | A company metaphor as a core concept is a second hierarchy beside participants. Roles stay participant attributes (M11) and delegation stays provenance (M2); a plugin may model an org.                                                                                                                    |
| PC5 | `companies.sh`: export/import a whole organization (agents, skills, tasks) as Markdown files with front matter.                                                                                      | `ADAPT`  | Fold into packs (GC3): a pack exports agent presets, skills and automations too (golden rule 5, "Portable by design").                                                                                                                                                                                      |

### Gas City — six primitives: agent, bead, formula, rig, pack, event

| #   | Idea                                                                                                                                                                                                         | Tag     | Why                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GC1 | Bead: one durable unit of work (id, title, status, type) with blocking `needs` edges; a bead with an open blocker is invisible to agents, so ordering needs no central scheduler; work outlives any session. | `ADAPT` | A work item record in the backlog plugin (H21/R8) with `needs` edges and a readiness query. Do **not** make mail and sessions beads too: messages and threads already own those facts. |
| GC2 | Formula: a written-down method (TOML steps, deps, vars) compiled to a graph and materialized as work; `formula show` previews, `version-check` catches drift from the method.                                | `ADAPT` | The declarative composition format (O20) compiled into `runs`; preview is `operations.explain` on a dry run; runs already pin their plan, so drift is a diff of pins.                  |
| GC3 | Pack: the unit of configuration (agents, formulas, orders, skills, MCP, doctor checks); the city is the root pack and imports others; "the same engine becomes a different orchestrator by swapping packs".  | `ADOPT` | Exactly our `packs.*` grown beyond plugins + config presets. Golden rules 4–5; no new concept.                                                                                         |
| GC4 | Order: trigger (cron, cooldown, condition query, event, manual) + formula. Health patrol is just an order.                                                                                                   | `ADOPT` | The shape of D13/D14 (`WHEN`/`IF`/`THEN`). Take `cooldown` and `condition` triggers; checks become automations, not a subsystem.                                                       |
| GC5 | Events with a monotonic sequence, replayable from any point; humans, agents and event-triggered orders read the same stream.                                                                                 | `ADOPT` | We have `events.watch { after }`; make automations consume it instead of a private bus (P-4, "One contract, many entry points").                                                       |
| GC6 | Agent pools sized each tick by a `scale_check` query between min and max; on restart the orchestrator adopts live sessions instead of respawning.                                                            | `ADAPT` | Pools for fleet (R2/L10) later; "adopt, don't respawn" now for `processes` and external runtimes after a restart ("Failure is a normal path").                                         |

### Symphony — issue tracker → isolated autonomous runs (spec + Elixir reference)

| #   | Idea                                                                                                                                                               | Tag      | Why                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| SY1 | `WORKFLOW.md` repository contract: front matter (`tracker`, `polling`, `workspace`, `hooks`, `agent`) + prompt template, reloaded live, validated before dispatch. | `ADAPT`  | A project automation file decoded by Schema and hot-reloaded through config (golden rule 2); the prompt stays versioned with the code.     |
| SY2 | One authoritative orchestrator state; reconciliation stops a run whose issue became ineligible; bounded concurrency; exponential backoff.                          | `ADOPT`  | The semantics issue-driven runs need on top of `runs` (D15–D17).                                                                           |
| SY3 | A successful run ends at a workflow-defined handoff state (`Human Review`), not `Done`.                                                                            | `ADOPT`  | Autonomous work lands in review (pairs with PC2); never silently "done".                                                                   |
| SY4 | No database; the tracker and the filesystem are the recovery source.                                                                                               | `REJECT` | We are durable by construction. The tracker stays the authority for issue state; we store run state only ("one source of truth per fact"). |

### Multica — humans and agents as one team

| #   | Idea                                                                                               | Tag     | Why                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| MU1 | Agents in the same assignee picker as humans; squads where a leader routes work.                   | `ADAPT` | Participants already include agents; assignment on a work item takes any participant. Squads stay a plugin. |
| MU2 | "Reply while it works and the message lands in the current run, not the next one."                 | `ADOPT` | Wording and behavior for `agent.steer` in every UI.                                                         |
| MU3 | Execution log replaying every tool call, timestamped; inbox pings only when an agent needs a call. | `ADOPT` | The run inspector (B5/B6) over the runs journal we already keep.                                            |

### Vibe Kanban — the issue is the prompt

| #   | Idea                                                                                                    | Tag      | Why                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| VK1 | An issue becomes the workspace prompt; several attempts per task (other agent, variant or base branch). | `ADAPT`  | A backlog item links to N threads; best-of-N (G20) is N attempts on one item. No separate "attempt" store. |
| VK2 | Comments on diff lines are delivered to the agent with the next message.                                | `ADOPT`  | G11: `changes.annotate` notes attached to the next `agent.steer`.                                          |
| VK3 | Branch header with ahead/behind, rebase, merge; merging moves the task to Done.                         | `ADAPT`  | `workspaces.integrate` exists; an `observe` contribution moves the linked item.                            |
| VK4 | The kanban board as the center of the product.                                                          | `REJECT` | Our center is threads and operations; a board is one view of the backlog plugin, not the shell.            |

### Temporal Agent Kit — an agent is a Temporal workflow

| #   | Idea                                                                                                      | Tag      | Why                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| TA1 | Mid-turn steering "rides the next tool result"; per-message events; attach and resume a stream by offset. | `ADOPT`  | The precise semantics for `agent.steer` delivery (same as cmux and Happier); offsets match `events.watch`. |
| TA2 | Observable agent state as a stream of patches from offset 0.                                              | `ADAPT`  | Extend threads' snapshot + delta (M3) to run state for the inspector.                                      |
| TA3 | Depend on a Temporal cluster.                                                                             | `REJECT` | `effect/workflow` and `runs` cover durability without extra infrastructure ("Pay only for what you use").  |

---

## Workbenches

### Paseo — lean core, every device, self-hosted

| #   | Idea                                                                                                                                                                                                                          | Tag                                                                                                                  | Why                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| PS1 | Product rule: low floor, high ceiling; "you should not need to know that plugins exist"; every addition has a lasting cost.                                                                                                   | `ADOPT`                                                                                                              | Adopted here as the coherence filter above.                                                                                                       |
| PS2 | Relay with Noise `NK` end-to-end encryption; pairing by QR transfers the daemon's public key; the relay is zero-knowledge; relay stays off until pairing consent.                                                             | `ADAPT` **Done:** [`plugins/relay`](../plugins/relay/README.md) (X25519/HKDF/AES-GCM on WebCrypto instead of Noise). | A `relay` transport plugin for phone access (H23), keyed by our `did:key` identity ("Identity is independent of location"); off by default.       |
| PS3 | Connected hosts: daemon A registers B; caller grants are intersected with the link's authority; no second hop; a remote child's finish is watched durably and, after three failed observations, reported as "status unknown". | `ADAPT`                                                                                                              | Federation and fleet delegation: grant intersection is our capabilities; the honest "unknown, not finished" notice is "Failure is a normal path". |
| PS4 | Restart recovery: off by default, records intent at shutdown, sends "Resume working." to running agents; best effort.                                                                                                         | `ADAPT`                                                                                                              | Native runs are journaled already; adopt the opt-in resume prompt only for external CLI runtimes, whose turns we cannot journal.                  |
| PS5 | Usage sources as plugins, one per provider login.                                                                                                                                                                             | `ADOPT`                                                                                                              | `ai-accounts` quota readers stay per-kind drivers; check parity, nothing new.                                                                     |

### cmux — the native terminal for agents

| #   | Idea                                                                                                                                                                                                 | Tag      | Why                                                                                                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| CM1 | Attention from standard terminal escapes (OSC 9/99/777): pane rings, unread badges, jump to the newest unread, an OS notification.                                                                   | `ADOPT`  | `processes` parses OSC 9/99/777 into `notifications.send`; the web UI shows the badge. Works for any CLI with no hook (M5/M8).           |
| CM2 | Agent messages go through the recipient's own hooks, never typed into its terminal; states `queued → delivered → read`, `failed` when messages are off; delivery waits while a human prompt is open. | `ADAPT`  | The M9 agent-to-agent channel as an XState lifecycle on `messages`; delivery to external runtimes through their steer/hook path.         |
| CM3 | `cmux hooks setup <agent>` writes hooks into 20 agents' global configs for state and session restore.                                                                                                | `ADAPT`  | Observe external sessions (O22 in reverse), but opt-in, scoped to a profile and reversible with a shown diff ("Explicit over implicit"). |
| CM4 | Native Swift app on libghostty.                                                                                                                                                                      | `REJECT` | The UI is Foldkit on every device; a native shell is a second UI stack.                                                                  |

### Happier — multi-device control room, end-to-end encrypted

| #   | Idea                                                                                                                                                 | Tag     | Why                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| HA1 | Content encrypted on devices by default; the server sees only routing metadata; self-hosters choose a storage policy.                                | `ADAPT` | Encrypt thread content client-side for relay and shared-server deployments; plain local storage stays the default ("complexity is opt-in"). |
| HA2 | Move a live session to another machine, working tree included.                                                                                       | `ADAPT` | Federation handoff exists; add a workspace snapshot transfer through `workspace-jj` (G16).                                                  |
| HA3 | Pending delivery: "Steer now" (no interrupt, falls back to the next safe slot) versus "Send now" (interrupt and send); idleness proven, not assumed. | `ADOPT` | Two explicit actions and delivery states for C10; the UI never guesses.                                                                     |
| HA4 | Cross-agent subagents: Claude asks Codex for a review.                                                                                               | `ADAPT` | When subagents land (H10), the target of a delegation is any `agent.run` runtime; no new concept.                                           |

### Orca — bots inside an agent IDE

| #   | Idea                                                                                                                                                                                        | Tag     | Why                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| OR1 | Orchestration vocabulary: Run (namespace + coordinator inbox), Task (`pending/ready/dispatched/completed/failed/blocked`), Dispatch (one attempt, owns completion), Message, Decision gate. | `ADAPT` | The smallest complete vocabulary seen; map it onto `runs`, the work item (GC1), the inbox and approvals. "Dispatch = attempt" matches VK1. |
| OR2 | The coordinator starts workers and ends its turn; the runtime wakes it when a worker reports, asks or stops.                                                                                | `ADOPT` | No polling (AGENTS baseline rule 5); the agent loop wakes the parent from the inbox, like DSH's subagent completion notices.               |
| OR3 | Bots: hand a job from Slack, Linear or GitHub to your own Claude Code or Codex; come back to a tested PR.                                                                                   | `ADAPT` | A trigger (D15) plus `agent-runtimes`; a bot is an automation, not a product.                                                              |
| OR4 | Every CLI command prints a short view with the next step last; `--json` prints the same fields; `--full --json` everything.                                                                 | `ADOPT` | The `mao` output convention for C12; the next step is the recovery path ("Every error says how to recover").                               |

### Paradev (formerly Superset) — run an army of coding agents

| #   | Idea                                                                                                                            | Tag      | Why                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| PD1 | "One mental model, five concepts" page (projects, workspaces, terminals, agents, devices) and recipes showing how they compose. | `ADOPT`  | maocode needs its one page: operations, plugins, threads, runs, workspaces, participants. |
| PD2 | "What happens when you…" table: close, quit, update, restart × agents keep running × reachable from other devices.              | `ADOPT`  | Document `processes` and `mao serve` the same way ("State is explicit").                  |
| PD3 | Ports detected per workspace next to setup/teardown scripts.                                                                    | `ADOPT`  | Small addition to workspace recipes (H8).                                                 |
| PD4 | Thirty SaaS plugins (Stripe, Gmail, YNAB, …).                                                                                   | `REJECT` | Bloat for a coding harness; the MCP client covers them.                                   |

### Emdash

| #   | Idea                                                                                                                                      | Tag      | Why                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| EM1 | ADRs: host-authoritative workspaces, registry single writer, cancellation is best effort across planes, tombstone-and-reconcile deletion. | `ADOPT`  | Review checklist for `workspace-jj` and fleet.                           |
| EM2 | Issue intake from ten trackers.                                                                                                           | `REJECT` | One tracker contract, adapters as plugins; ship Linear and GitHub first. |

---

### Dockview, Trellis and the dshfiles workbench — docking layouts

| #   | Idea                                                                          | Tag      | Why                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DK1 | Grid of branches and leaves, tab groups, floating groups, maximize (dockview) | `ADAPT`  | **Done:** [`packages/workbench`](../packages/workbench/README.md) rebuilds it as Schema data with pure operations and a checked invariant (full table in its README) |
| DK2 | Drop targets: tab strip, group centre and edges, layout edge (dockview)       | `ADOPT`  | Same targets, precedence written down and tested                                                                                                                     |
| DK3 | Popout windows (dockview)                                                     | `REJECT` | A second window needs its own runtime and connection; floating groups cover the need                                                                                 |
| DK4 | View types versus views, placement with reuse and singletons (Trellis)        | `ADAPT`  | Panel kinds versus instances, `instanceKey`, `multiple: false`; Trellis's license is not free for commercial use, so no code                                         |
| DK5 | One panel registry for every plugin, named layouts (dshfiles workbench)       | `ADOPT`  | `registerKind`; presets as `workbench.presets.*` operations instead of `localStorage` keys                                                                           |

## Harnesses

### pi

| #   | Idea                                                                                                                                                                       | Tag      | Why                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PI1 | `pi-codemode`: QuickJS in WebAssembly, one API across a Node worker thread and a Cloudflare Durable Object sandbox.                                                        | `ADAPT`  | Our `code.run` sandbox is a Node process; add a workerd/DO implementation behind the same operation (golden rule 6).                                                            |
| PI2 | `pi-durable`: commit to storage before anything is shown; a process killed mid-turn resumes.                                                                               | `ADOPT`  | Make "committed before shown" a tested invariant of agent-loop streaming.                                                                                                       |
| PI3 | `pi-env`: a remote execution environment over SSH; the daemon is deployed on demand, named by its SHA-256 and verified before every start; host keys accepted out of band. | `ADAPT`  | Fleet worker bootstrap (L8/L9): content-addressed worker, verified start.                                                                                                       |
| PI4 | `chord`: objects across processes, references, plugins reloaded host by host.                                                                                              | `REJECT` | Kernel generations already do this; convergence validates the design, a second object runtime would not.                                                                        |
| PI5 | `pi-tui`: components render to lines, line-level differential rendering, CSI 2026 synchronized output, bracketed paste, app-owned alt-screen viewport.                     | `ADAPT`  | `apps/tui` keeps synchronized output and paste handling but diffs cells, not lines (09 "TUI renderer").                                                                         |
| PI6 | opencode's TUI on `@opentui/core` (Zig core via Bun FFI) with a SolidJS reconciler; Codex's on ratatui with `insta` snapshots of rendered buffers.                         | `ADAPT`  | We took Codex's model (cell buffer diff, snapshots of the renderer's string output) on `effect/Terminal`; opentui rejected: Bun FFI, native binaries, a second component model. |

### Goose

| #   | Idea                                                            | Tag      | Why                                                                                        |
| --- | --------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| GO1 | Speaks ACP both ways (server for Zed, client for other agents). | `ADOPT`  | H23 ACP: Zed and Cursor drive any ACP agent; maocode becomes one more editor-native agent. |
| GO2 | Recipes: shareable parameterized agent tasks.                   | `ADAPT`  | Pack content (GC3) or skills, not a third format.                                          |
| GO3 | In-process local models.                                        | `REJECT` | Not now; a models provider plugin can add it.                                              |

### Claude Code

| #   | Idea                                                                                      | Tag     | Why                                                                                                                             |
| --- | ----------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------- |
| CC1 | A plugin bundles commands, agents, hooks, skills and MCP servers; marketplaces list them. | `ADAPT` | Same shape as GC3; add an adapter that loads a Claude Code plugin directory as a pack ("Compatibility at the boundaries", O22). |

## Closed products (docs only)

| #   | Project   | Idea                                                                                                                                                                  | Tag     | Why                                                                                                                         |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| CO1 | Conductor | Workspace lifecycle: create → work → review diff → PR → merge → archive.                                                                                              | `ADAPT` | Explicit workspace states in `workspace-jj` with an archive step.                                                           |
| CU1 | Cursor    | Cloud agents return artifacts (screenshots, videos, logs) proving how they verified the change; teammates open the run read-only or, if enabled, follow up.           | `ADOPT` | Proof per feature (golden rule 9) for agents: verification artifacts attached to the run (H22).                             |
| ZE1 | Zed       | External agents in the editor over ACP.                                                                                                                               | `ADOPT` | Same as GO1.                                                                                                                |
| FA1 | Factory   | The agent _stages_ settings changes; the user applies them; apply is sequential, each change checked against the state captured at staging, no overwrite on conflict. | `ADAPT` | Agent-proposed configuration (O21/X12): `config.propose` with a captured base and conflict check, applied only by the user. |

## Agent systems (Joel Hooks)

| #   | Project   | Idea                                                                                                                                                                                       | Tag      | Why                                                                                                                  |
| --- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------- |
| RS1 | rat-stack | One contract projected to command, HTTP, toolkit, RPC and code mode (`toCommand`, `toHttpApi`, `toToolkit`, `toRpc`, `toCodeMode`).                                                        | `ADOPT`  | Golden rule 3 confirmed from outside; compare `toCodeMode` with `declarationsFor` and borrow what is missing.        |
| RS2 | rat-stack | Typed flags with stable rollouts, audited writes and removal dates.                                                                                                                        | `ADAPT`  | Config options carry `deprecated`/`removeAfter` so a stale option is visible, not silent.                            |
| MI1 | Mischief  | A plan is data naming registry steps, never code; strict decoding; the human approves one envelope per run, then the plan acts inside it; confidence ladder (cheap model → think → human). | `ADAPT`  | An approval envelope (scope + budget) on `runs`: approve once, autonomy inside, ask outside. Pairs with PC1 and PC2. |
| MI2 | Mischief  | Each durability rule exists because a generated property with a crash schedule found the bug.                                                                                              | `ADOPT`  | Property tests with crash/pause schedules for `runs` ("Correctness is verifiable").                                  |
| MI3 | Mischief  | Devtools record, replay and diff capability calls.                                                                                                                                         | `ADOPT`  | Record operation calls, replay them, diff the results: the base for evals (G33/G34).                                 |
| PE1 | peons     | Refuse before spending; the spend ledger is append-only facts and "calls used" is a projection; a template's identity is its digest.                                                       | `ADOPT`  | Budgets (PC1) as a projection over `usage.record` facts; packs pinned by content hash like plugins.                  |
| PE2 | peons     | `verifyQuotes`: every quote in a verdict must be an exact substring of the document it cites.                                                                                              | `ADOPT`  | A cheap hallucination check for review agents (G10).                                                                 |
| RK1 | Rat King  | Encrypted agent network on AT Protocol (pre-alpha).                                                                                                                                        | `REJECT` | Our federation is `did:key`; an AT Protocol identity adapter can come later if it converges.                         |

### joelclaw and "the memory system that watches itself"

What it is: a **run archive** under the curated notes. Every Claude Code turn (a `Stop` hook) and pi turn (`turn_end`) ships its raw JSONL delta, tracked by byte offset, to a central node; runs form a tree through `parent_run_id`; chunks are indexed with BM25 + vectors (`qwen3-embedding`, Matryoshka 768-dim); the blob store is authoritative and the search index is rebuildable; the privacy filter comes from the caller's bearer, never from the request body; embedding calls go through three priority lanes (`query` > `ingest-realtime` > `ingest-bulk`), which cut query latency during a backfill from 8–10 s to 338 ms.

Compared with maocode: `plugins/memory` is the curated layer (scoped notes, ranked search, bounded digest; no embeddings, no supersede, H20 partial) and `threads.search` covers maocode's own threads. Nothing captures external CLI sessions, and no index is declared rebuildable. dshfiles' `memory`/`optmem-core` were not re-read for this plan.

| #   | Idea                                                                                                        | Tag     | Why                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| JC1 | Capture external sessions (Claude Code, Codex, pi) as runs by delta offset, so `threads.search` finds them. | `ADAPT` | Through `agent-runtimes`, which already drives those CLIs; one search for every harness the user runs. |
| JC2 | The raw store is authoritative; every index is derived and rebuildable.                                     | `ADOPT` | "Cache by correctness": a schema or embedding change is a re-walk, not a migration.                    |
| JC3 | Visibility derived from the authenticated principal, never from input.                                      | `ADOPT` | Already how `memory` scopes notes; pin it with a test that a spoofed scope fails.                      |
| JC4 | Priority lanes in front of a serializing model server: interactive work is never starved by bulk.           | `ADOPT` | When embeddings land (H20): a bounded queue with lanes ("Bound everything").                           |

**For the self-improvement loop** (another agent is building it), from `joelclaw/docs/inngest-functions.md` and `SYSTEM.md`:

1. **Bounded actions.** The observer returns one value of a closed enum (`noop | pause | resume | reprioritize | escalate …`), never free-form edits. For us: `note | supersede | forget | propose-config | open-item`.
2. **Modes per action family:** `off | dry-run | enforce`; dry-run proposals land in the inbox. It spends tokens, so it ships off (AGENTS "Writing plugins" 1).
3. **Deterministic noop first.** No new runs, no fresh failures since the last pass → `noop` without a model call (the fast path stays fast).
4. **Never touch the canonical checkout.** joelclaw's `friction-fix` automation checked out branches in the live repo and is now disabled by default; our fixes go to a JJ workspace behind a review gate (PC2).
5. **Bounded model step.** The review pass has a short timeout and one fallback, so a slow model never leaves the loop running.
6. **Inputs are facts:** failed operations, user corrections (`feedback` notes), repeated retries, stalled goals; outputs are curated notes ("Storage is not the goal; output is", `BRAIN.md`).

---

## Prioritized: what to do with the ADOPT/ADAPT items

Ordered by value per unit of work, each mapped to the existing wave in [14-gap-audit.md §17](14-gap-audit.md#17-next-what-to-build-first-in-waves) or proposed as a new row.

| #   | Item                                                                                       | Ideas                       | Lands in                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | Steering delivery: "steer now" vs "send now", delivery states, rides the next tool result  | HA3, TA1, CM2, MU2          | Wave 1 item 9 (C10) — landed: `agent.steer { mode: 'next-step' \| 'now' }`, `SteerDelivery` states, web/CLI              |
| 2   | Attention from OSC 9/99/777 and badges in the web UI                                       | CM1, PD2                    | Wave 1 item 5 (M5, M8) — landed: `@maocode/inbox/osc`, `notifications.terminal`, web thread badges                       |
| 3   | Coordinator wakes on worker report; Orca's run/task/dispatch/gate vocabulary for subagents | OR2, OR1, HA4               | Wave 2 item 4 (H10) — OR2 landed: `plugins/delegation` on `plugins/triggers`                                             |
| 4   | Diff-line comments delivered to the agent; quote verification for review agents            | VK2, PE2                    | Wave 2 item 2 (G10, G11) — landed: `plugins/reviews` (comments ride the next message, quote check)                       |
| 5   | Packs carry agent presets, skills, automations and MCP; load Claude Code plugins as packs  | GC3, CC1, PC5, GO2          | Wave 5 item 1 (K13b) — landed: pack schema 2 + Claude Code adapter (`plugins/plugin-manager`), `plugins/skills`          |
| 6   | Automations: orders shape, `WORKFLOW.md`-style project file, reconciliation, handoff state | GC4, GC5, SY1–SY3, PC3, OR3 | Wave 3 items 3–4 (D13–D17) — triggers landed (GC4/GC5/PC3: `plugins/triggers`, `.maocode/triggers/*.json`); SY2/SY3 open |
| 7   | Review stages enforced at completion; approval envelope per run                            | PC2, MI1, SY3               | Wave 3 item 5 (G12) — landed: review gates and approval envelopes (`plugins/reviews`)                                    |
| 8   | Budgets as a projection over usage facts, soft/hard thresholds, refuse before spending     | PC1, PE1                    | Wave 5 item 3 (R5); propose moving earlier, before autonomous runs ship                                                  |
| 9   | Run archive for external sessions, rebuildable index, priority lanes                       | JC1–JC4                     | H20 — landed (BM25, no vectors yet): `plugins/sessions`, `mao sessions …`                                                |
| 10  | E2E relay with QR pairing on `did:key`; client-side encrypted thread content               | PS2, HA1                    | Wave 5 item 5 (F9, F12), H23 — **new row** "relay transport"                                                             |
| 11  | ACP server so Zed, Cursor and Goose drive maocode                                          | GO1, ZE1                    | H23                                                                                                                      |
| 12  | Agent-staged configuration changes with conflict check                                     | FA1, RS2                    | Wave 4 item 2 (O21, X12)                                                                                                 |
| 13  | Work items with `needs` edges, attempts per item, review on merge                          | GC1, VK1, VK3, OR1, MU1     | Wave 6 item 5 (H21, R8)                                                                                                  |
| 14  | Crash-schedule property tests; record/replay/diff of operation calls                       | MI2, MI3, PI2               | Wave 6 item 2 (B10, G33, G34)                                                                                            |
| 15  | Verification artifacts attached to a run                                                   | CU1                         | Wave 2 item 5 (H22)                                                                                                      |
| 16  | Docs: one-page model, "what happens when you…" table, CLI next-step output                 | PD1, PD2, OR4               | C12 and the READMEs; no code                                                                                             |
| 17  | Remote delegation with honest "status unknown"; adopt live sessions after restart          | PS3, PS4, GC6, PI3          | Wave 5 item 4 (L8–L10)                                                                                                   |
| 18  | Codemode sandbox on workerd/Durable Objects                                                | PI1                         | Wave 2 item 1 follow-up (G18), golden rule 6                                                                             |
