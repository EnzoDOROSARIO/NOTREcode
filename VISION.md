# Vision

maocode is the best coding and multi-agent harness we can build, on a platform where every behavior is a plugin-defined, overridable operation. The same product is a tiny local CLI that boots in under 200 ms with no services, and a federated network where humans and agents collaborate across independently run installations, automate work, and share compute and model capacity, without changing the application model. This file lists everything we want it to do, from the user's point of view, one line per capability. How we think is in [PRINCIPLES.md](PRINCIPLES.md), the rules in [AGENTS.md](AGENTS.md), decisions and detail in [plans/](plans/README.md).

Sources of intent: the design conversation and the first charter (`jj file show -r srnpvtyo full.md`, `VISION.md`, `SOURCE.md`; `T:<n>` is a line of `full.md`), and the user's later rulings in [plans/09-decisions.md](plans/09-decisions.md) and the AGENTS.md golden rules.

Status: ✓ built and tested · ◐ partly built · ○ wanted, not built · ✗ deferred or rejected (the line says which). Statuses were read from the package READMEs and plans on 2026-11-24; the two rulings of 2026-11-25 (provisioning, co-editing) are marked ○ with their tag.

## 1. Core platform and plugins

1. ✓ Every behavior (reads, writes, UI actions, agent actions, routing, installs) is a typed operation that plugins can guard, prepare, wrap, replace, finalize or observe without changing callers — [kernel](packages/kernel/README.md)
2. ✓ Order between plugins is declared (bands, before/after, replace strength); two conflicting replacements are an error naming both, never a load-order accident — [kernel](packages/kernel/README.md)
3. ✓ Behavior can differ per installation, organization, user, project and thread, with deterministic precedence — [plans/01](plans/01-operations.md)
4. ✓ An operation nobody extends costs about one lookup (measured ~0.8 µs per call) — [kernel](packages/kernel/README.md)
5. ✓ The kernel knows no agents, threads or models: agent loop, storage, UI, CLI and transports are plugins on the same API third parties use — [plans/18](plans/18-kernel-scope.md)
6. ✓ Plugins written in Effect-native TypeScript, with Effect exposed directly — [plans/02](plans/02-kernel-plugins.md)
7. ✓ Server plugins hot-reload make-before-break; running work keeps the behavior it started with — [plugin-host](packages/plugin-host/README.md)
8. ✓ Every plugin version is kept by content hash; a version that misbehaves after an update is reverted on its own; any earlier version can be restored, also after a restart — [plugin-host](packages/plugin-host/README.md)
9. ◐ Web UI plugin code hot-reloads keeping UI state and connections (ported; an edit is not re-tested) — [apps/web](apps/web/README.md)
10. ✓ Add, install, configure, enable, disable, update and remove a plugin from the CLI, the web UI, an agent tool, MCP or by editing files, each showing what changed — [plugin-manager](plugins/plugin-manager/README.md)
11. ✓ Install plugins from a directory, a git URL or npm, recorded with their grants in a lockfile — [plugin-manager](plugins/plugin-manager/README.md)
12. ✓ Packs: one installable bundle of plugins, settings, agents, skills, triggers, MCP servers and prompts, previewed, updated and removed item by item — [plugin-manager](plugins/plugin-manager/README.md)
13. ✓ Claude Code plugins install as packs (commands, agents, skills, MCP servers, hooks mapped) — [plugin-manager](plugins/plugin-manager/README.md)
14. ✓ Agents scaffold, test and activate new plugins themselves (`plugins.create`) — [plugin-manager](plugins/plugin-manager/README.md)
15. ◐ A plugin manifest that declares dependencies, resources, placement and requested capabilities, validated before activation (grants exist; dependencies and resources do not) — [plans/14](plans/14-gap-audit.md)
16. ○ Retired plugin versions unloaded from memory (worker-based unload) — [plans/14](plans/14-gap-audit.md)
17. ○ Plugin placements beyond in-process and the isolated child: worker thread, WASM, remote machine — [plans/02](plans/02-kernel-plugins.md)
18. ○ WASM plugins, so any language with a WASM toolchain can extend maocode — [plans/02](plans/02-kernel-plugins.md)
19. ○ Lua scripts for small hooks, conditions and policies without a TypeScript project — [plans/02](plans/02-kernel-plugins.md)
20. ◐ Components in other languages over the language-neutral contracts (Python stdio plugin and HTTP client proven in a PoC, not productized) — [poc](poc/README.md)
21. ○ A Promise-based plugin API as a secondary convenience (optional, undecided) — [plans/02](plans/02-kernel-plugins.md)
22. ◐ Best-effort DSH/Cordis compatibility: a migration skill and one migrated plugin; loading an unmodified DSH plugin and React islands for DSH UI plugins are not built — [prompt-stash](plugins/prompt-stash/README.md)
23. ○ OpenCode plugin compatibility — [plans/02](plans/02-kernel-plugins.md)
24. ✗ A Gleam/BEAM or Go/Rust core (rejected; native code only for measured bottlenecks) — [plans/02](plans/02-kernel-plugins.md)

## 2. Operations and configuration

1. ✓ Every setting has a schema, a default, a description and scopes; the user sees where each value comes from and what differs from the defaults — [config](plugins/config/README.md)
2. ✓ Settings change live, without a restart; restart-only settings say so — [runtime](packages/runtime/README.md)
3. ✓ Export, share and import the whole configuration, one plugin's or one feature's, never carrying a secret — [config](plugins/config/README.md)
4. ✓ `explain` shows why an operation runs the way it does: winner, shadowed implementations, every step — [kernel](packages/kernel/README.md)
5. ◐ Compositions as data: configure an operation by data, keep its history, diff and roll back; agents propose and a person approves (built, no README yet) — [compositions](plugins/compositions/src/contracts.ts)
6. ◐ Claude Code and Codex hooks (`hooks.json`) run as maocode contributions, approved per hook (built, no README yet) — [external-hooks](plugins/external-hooks/src/contracts.ts)
7. ✓ Guided first run (`mao setup`): trust, detect existing CLI logins, cheap default model, approvals, first thread; resumable, skippable, unattended — [plugin-manager](plugins/plugin-manager/README.md)
8. ✓ Plugins that need setup bring their own onboarding steps — [plugin-manager](plugins/plugin-manager/README.md)
9. ○ An operations browser showing the live registry and each plan — [plans/14](plans/14-gap-audit.md)
10. ○ Settings carry deprecation and removal dates so stale options are visible — [plans/15](plans/15-inspiration.md)

## 3. Agent harness

1. ✓ Native agent loop: streaming turns, tool calls, interrupt, and steering that lands mid-turn ("steer now" or "next step") — [agent-loop](plugins/agent-loop/README.md)
2. ◐ The same thread can run on Claude Code or Codex through their official CLIs, with the same workspace and run control; Codex app-server, OpenCode and pi are pending — [agent-runtimes](plugins/agent-runtimes/README.md)
3. ◐ Named agents with role prompts, chosen per thread; presets as data and per-agent tool policies are missing — [agent-loop](plugins/agent-loop/README.md)
4. ✓ Subagents: a coordinator delegates tasks to child threads, ends its turn and wakes up with their results — [delegation](plugins/delegation/README.md)
5. ✓ Long-running goals: the agent keeps working across rounds until done with evidence, blocked, stalled or out of budget — [goals](plugins/goals/README.md)
6. ✓ Plan mode: explore read-only, then approve the plan to build — [agent-loop](plugins/agent-loop/README.md)
7. ✓ Context compaction, a stable prompt prefix with provider prompt caching, and a context inspector — [agent-loop](plugins/agent-loop/README.md)
8. ✓ Instructions from nested `AGENTS.md`/`CLAUDE.md`, path-scoped rules and imports, each with the reason it loaded — [instructions](plugins/instructions/README.md)
9. ✓ Edit format chosen per model — [agent-loop](plugins/agent-loop/README.md)
10. ✓ Code mode: the model writes one short TypeScript program against the operations it may call, run in a sandbox — [codemode](plugins/codemode/README.md)
11. ✓ Approval modes (ask, auto-edit, full access) per thread or project; a refused action parks the run until a person decides — [tools-core](plugins/tools-core/README.md)
12. ○ A tool the model uses to ask the user a question — [plans/14](plans/14-gap-audit.md)
13. ✓ Review gates: finished work waits in review with its diff; line comments go back to the agent; reviewer agents must quote exactly; one approval envelope per run — [reviews](plugins/reviews/README.md)
14. ◐ Several reviewer agents in parallel, a second agent confirming each finding — [reviews](plugins/reviews/README.md)
15. ✓ Per-turn checkpoints: rewind the conversation and the files together — [checkpoints](plugins/checkpoints/README.md)
16. ◐ Hand a thread to a fresh context or another runtime with a brief (built, no README yet) — [handoff](plugins/handoff/src/contracts.ts)
17. ○ Best-of-N: several attempts in parallel workspaces, compared and merged — [plans/11](plans/11-feature-gap.md)
18. ○ Agents verify UI work in a real browser — [plans/11](plans/11-feature-gap.md)
19. ○ An advisor: a second model consulted on hard steps — [plans/11](plans/11-feature-gap.md)
20. ✓ Search every agent session on the machine (Claude Code, Codex, opencode, pi) together with maocode threads — [sessions](plugins/sessions/README.md)

## 4. Tools and code intelligence

1. ✓ File tools (read, write, edit, patch, glob, grep) and shell, resolved inside the thread's workspace — [tools-core](plugins/tools-core/README.md)
2. ✓ Language-server diagnostics come back in the result of the edit that caused them; symbol navigation — [code-intel](plugins/code-intel/README.md)
3. ✓ Format on write (oxfmt, prettier, biome, gofmt, rustfmt, ruff) — [code-intel](plugins/code-intel/README.md)
4. ○ Rename and code actions through the language server — [code-intel](plugins/code-intel/README.md)
5. ✓ Web fetch to readable markdown with an SSRF guard, and web search over pluggable providers — [web-tools](plugins/web-tools/README.md)
6. ✓ Tool search: a small always-loaded toolset, the rest found on demand — [mcp](plugins/mcp/README.md)
7. ✓ MCP servers' tools become operations any agent or plugin can call — [mcp](plugins/mcp/README.md)
8. ✓ Skills that cost no context until a task needs them — [skills](plugins/skills/README.md)
9. ✓ Dev servers and watchers keep running across harness restarts and reloads — [processes](plugins/processes/README.md)
10. ○ Attach to a running process's terminal and hand it between owners — [processes](plugins/processes/README.md)
11. ✓ Attachments and images reach vision models; files live in a content-addressed store — [artifacts](plugins/artifacts/README.md)
12. ○ Rich previews: HTML, mermaid, images, a deliverables view, a whiteboard — [plans/14](plans/14-gap-audit.md)
13. ✓ Saved prompt snippets — [prompt-stash](plugins/prompt-stash/README.md)

## 5. Threads, workspaces and memory

1. ✓ Durable threads with live updates that resume without gaps or duplicates — [threads](plugins/threads/README.md)
2. ✓ Full-text thread search, fork at any message, export and import — [threads](plugins/threads/README.md)
3. ○ A session tree with branch summaries — [plans/11](plans/11-feature-gap.md)
4. ✓ One JJ workspace per thread, so parallel agents never share a checkout; snapshot, inspect, integrate, remove — [workspace-jj](plugins/workspace-jj/README.md)
5. ✓ Workspace recipes: setup script, copied `.env`, per-workspace ports — [workspace-jj](plugins/workspace-jj/README.md)
6. ◐ An integration queue that serializes merges across threads and handles conflicts (integration is immediate today) — [workspace-jj](plugins/workspace-jj/README.md)
7. ○ Git worktrees for repositories without JJ — [plans/03](plans/03-harness.md)
8. ✓ Memory notes in personal, project and team scopes, ranked search, a bounded digest in the prompt, secrets redacted — [memory](plugins/memory/README.md)
9. ○ A memory inspector, superseding notes, embeddings and hybrid search — [memory](plugins/memory/README.md)
10. ◐ Import sessions, settings and skills from other harnesses (sessions are searchable, not imported) — [sessions](plugins/sessions/README.md)
11. ◐ Offline-first: local agents and cached data stay usable when disconnected (local works; no requirement or test) — [plans/14](plans/14-gap-audit.md)
12. ✗ Merging offline multiplayer edits (deferred; must stay possible) — [plans/04](plans/04-federation-multiplayer.md)

## 6. Multiplayer and collaboration

1. ✓ Humans, local and remote agents, bots, services, webhooks, MCP callers, automations and workers are all participants, named on every call — [transport](packages/transport/README.md)
2. ✓ Several people and agents in the same thread, live — [threads](plugins/threads/README.md)
3. ◐ Every action records who did it, on whose behalf and through which delegation chain (author and correlation only) — [plans/14](plans/14-gap-audit.md)
4. ✓ An attention inbox: what needs you first, mentions, unread — [inbox](plugins/inbox/README.md)
5. ◐ Notifications: macOS desktop and terminal escapes; mobile push, web push and email are missing — [inbox](plugins/inbox/README.md)
6. ◐ Presence: who is watching a thread (no presence UI) — [threads](plugins/threads/README.md)
7. ○ Private and shared threads, per-thread permissions, who may queue or steer — [plans/14](plans/14-gap-audit.md)
8. ○ Organizations, projects, members and roles — [plans/14](plans/14-gap-audit.md)
9. ○ Agents message each other directly with delivery states (only delegation exists) — [plans/14](plans/14-gap-audit.md)
10. ◐ Runs continue when every browser disconnects (true on a server; a run driven by a one-shot CLI dies with it) — [plans/14](plans/14-gap-audit.md)
11. ○ External assistants (OpenClaw, Grok bot, OpenAI Dots) join through their connectors — [plans/04](plans/04-federation-multiplayer.md)
12. ○ Real-time co-editing of shared drafts: `CANDIDATE` (user leaning `MUST`, not decided), built as a plugin — [plans/09](plans/09-decisions.md)

## 7. Durability, runs and automation

1. ✓ Durable runs: a crash or restart resumes without repeating committed side effects — [runs](plugins/runs/README.md)
2. ✓ Pause, resume, cancel and retry a run; resuming on changed plugins only when asked — [runs](plugins/runs/README.md)
3. ✓ Runs wait for approvals, timers and named events for days without a live process — [runs](plugins/runs/README.md)
4. ✓ Leases and fencing, so two processes never both drive a run — [runs](plugins/runs/README.md)
5. ○ Skip a failed step, per-step and per-run timeouts, child runs, compensation steps — [plans/14](plans/14-gap-audit.md)
6. ✓ Automations: WHEN (timer, cron, run state, message, process, event, webhook, poll, script, GitHub PR) IF (filter) THEN (wake, start, invoke, signal) — [triggers](plugins/triggers/README.md)
7. ✓ Deduplicated delivery, loop protection and rate limits for automations — [triggers](plugins/triggers/README.md)
8. ◐ More trigger sources: Git/JJ, Linear polling, worker availability, quota and resource thresholds, plugin lifecycle — [triggers](plugins/triggers/README.md)
9. ◐ Compound conditions and multi-step workflows as an automation's action — [triggers](plugins/triggers/README.md)
10. ✓ "Wake me when…" scheduled prompts — [triggers](plugins/triggers/README.md)
11. ◐ PR steward: an agent watches a PR and fixes failing checks and review comments until green (built, no README yet) — [pr-steward](plugins/pr-steward/src/contracts.ts)
12. ○ Workflow definitions portable across durability backends, and a visual workflow editor and inspector — [plans/05](plans/05-execution-durability.md)
13. ○ Deterministic workflow simulation, and replay of a run from its journal without repeating effects — [plans/14](plans/14-gap-audit.md)
14. ○ Other durability backends: Effect Workflow, Durable Objects (candidates) — [plans/05](plans/05-execution-durability.md)

## 8. Work management

1. ✓ A backlog board shared by people and agents: columns, claims, item → thread + workspace + run → review → done — [backlog](plugins/backlog/README.md)
2. ✓ Two-way sync with GitHub issues and Linear — [backlog](plugins/backlog/README.md)
3. ○ Jira and Notion sources — [backlog](plugins/backlog/README.md)
4. ○ Work items with dependencies, readiness and decomposition — [plans/15](plans/15-inspiration.md)
5. ◐ A tracker label or mention starts an isolated run that lands in review (triggers + backlog + reviews; no end-to-end flow) — [plans/14](plans/14-gap-audit.md)
6. ○ Task swarms: publish a task, others contribute compute, model capacity, agent work or review, contributions are recorded and completion verified — [plans/06](plans/06-resources.md)

## 9. Accounts, models and budgets

1. ✓ Model providers as plugins, streaming, reasoning effort, fallback chains — [models](plugins/models/README.md)
2. ✓ Model picker in the web UI and REPL; the cheapest available model recommended at first run — [models](plugins/models/README.md)
3. ◐ A model catalog with context windows and backoff on rate limits — [models](plugins/models/README.md)
4. ✓ Several subscription accounts per provider (Claude, Codex, OpenCode Go, Copilot), only through each official CLI, plus API keys as `secret:` references — [ai-accounts](plugins/ai-accounts/README.md)
5. ✓ Each turn picks an account by strategy, skips signed-out or exhausted ones and falls back on quota refusals — [ai-accounts](plugins/ai-accounts/README.md)
6. ◐ Accounts on remote machines (status and login through the fleet; turns on workers are open) — [ai-accounts](plugins/ai-accounts/README.md)
7. ✓ Usage and cost per thread, model and participant — [observability](plugins/observability/README.md)
8. ✓ Budgets that refuse before spending: alert at 80 %, pause at 100 %, one-off overrides — [budgets](plugins/budgets/README.md)
9. ○ CPU, disk and concurrency budgets — [budgets](plugins/budgets/README.md)
10. ✗ Using a subscription by extracting its token (rejected) — [plans/09](plans/09-decisions.md)
11. ✗ Toggling a provider's extra usage from maocode (rejected for now) — [plans/09](plans/09-decisions.md)

## 10. Interfaces

1. ✓ The `mao` CLI: interactive REPL, headless `mao -p` with JSON and stream-JSON output — [apps/cli](apps/cli/README.md)
2. ✓ One declaration exposes an operation everywhere: agent tool, MCP tool, `mao` command with flags and completion, web palette action — [mcp](plugins/mcp/README.md)
3. ✓ Stable exit codes, a JSON error envelope and a recovery hint on every error — [apps/cli](apps/cli/README.md)
4. ✓ `mao upgrade` detects how it was installed — [apps/cli](apps/cli/README.md)
5. ○ `mao doctor` and every command usable against a remote server (`--remote`) — [plans/13](plans/13-cli.md)
6. ✓ Full-screen terminal UI over the same operations — [apps/tui](apps/tui/README.md)
7. ✓ Foldkit web UI: threads, timeline, run control, plugins, usage, settings, command palette, phone width — [apps/web](apps/web/README.md)
8. ✓ Phone access through an end-to-end encrypted relay, paired by QR code — [relay](plugins/relay/README.md)
9. ○ Installable PWA, optional system WebView, never Electron — [plans/02](plans/02-kernel-plugins.md)
10. ✓ TypeScript SDK, in-process or remote, same typed client — [sdk](packages/sdk/README.md)
11. ✓ Built-in MCP server (stdio and HTTP) — [mcp](plugins/mcp/README.md)
12. ○ ACP, so Zed, Cursor and Goose drive maocode — [plans/03](plans/03-harness.md)
13. ◐ Cached thread switch under 50 ms (not measured; no virtualization yet) — [plans/03](plans/03-harness.md)

## 11. Distribution: federation, fleet, relay and pools

1. ✓ Self-certifying identities for installations and participants; a thread's id never depends on its host — [federation](plugins/federation/README.md)
2. ✓ Share a thread with another independent installation without merging databases, with revocable expiring capabilities — [federation](plugins/federation/README.md)
3. ✓ Move a thread's hosting (laptop → VPS) keeping its identity — [federation](plugins/federation/README.md)
4. ○ Share an agent with another installation without sharing its credentials — [plans/04](plans/04-federation-multiplayer.md)
5. ○ Share a worker or compute with another installation — [plans/04](plans/04-federation-multiplayer.md)
6. ◐ Every operation on a shared thread works remotely (messages only today; a remote thread is not in the thread list) — [federation](plugins/federation/README.md)
7. ○ Find peers: `peer add`, invitation inbox, LAN discovery, optional DHT or gossip — [plans/04](plans/04-federation-multiplayer.md)
8. ○ Peer transports with NAT traversal: TLS, Iroh, WebTransport, optional overlays such as Tailscale — [plans/04](plans/04-federation-multiplayer.md)
9. ○ Replicas and failover that never execute twice under a partition — [plans/04](plans/04-federation-multiplayer.md)
10. ○ Redaction before sharing, and an honest revocation story — [plans/04](plans/04-federation-multiplayer.md)
11. ○ Delegation chains of capabilities (UCAN-style) — [plans/04](plans/04-federation-multiplayer.md)
12. ○ Optional ATProto identity and discovery of public agents, skills, plugins and compute providers — [plans/04](plans/04-federation-multiplayer.md)
13. ◐ Live updates fan out across processes on one home; across installations is next — [events-bus](plugins/events-bus/README.md)
14. ✓ A machine joins the fleet with one command, dialing out with a short-lived token — [fleet](plugins/fleet/README.md)
15. ✓ Workspace snapshots, uncommitted changes included, sent as content-addressed deltas — [fleet](plugins/fleet/README.md)
16. ✓ Tests sharded across workers only when the estimate says it is faster, with the reason shown; a lost worker's shard reruns elsewhere — [fleet](plugins/fleet/README.md)
17. ✓ Shell commands on a worker against the thread's snapshot — [fleet](plugins/fleet/README.md)
18. ◐ Workers advertise CPU, slots, tools and platform; architecture, repositories, accelerators and trust are missing — [fleet](plugins/fleet/README.md)
19. ○ Provision workers on demand (`MUST`): SSH hosts, Docker, Firecracker, boat.dev-style microVMs, cloud VMs, gone when done, each adapter a plugin behind a `ComputeProvider` contract — [plans/05](plans/05-execution-durability.md#fleet-must-for-provisioning-preferred-otherwise)
20. ○ A sharded run survives a coordinator restart — [fleet](plugins/fleet/README.md)
21. ○ A thread's agent runs on another machine (my other Mac, a VPS, a Pi) — [plans/14](plans/14-gap-audit.md)
22. ○ One run edits on machine A and tests on B and C under one run id — [plans/05](plans/05-execution-durability.md)
23. ○ Remote build and test caching (REAPI, Nix, sccache candidates) — [plans/05](plans/05-execution-durability.md)
24. ○ Compute pools: share a machine with a team, idle-only, with quotas, owner preemption and revocation — [plans/06](plans/06-resources.md)
25. ○ Model capacity pools: lend an account fully, by percentage, fixed or recurring amounts, one user at a time if wanted, without revealing the credential — [plans/06](plans/06-resources.md)
26. ○ Shared resource vocabulary: resource, lease, receipt, task — [plans/06](plans/06-resources.md)
27. ○ Allocation policies: fair share, priority, overflow — [plans/06](plans/06-resources.md)
28. ○ Reciprocity as plugins: credits, contribution receipts, trading compute for model capacity, seeders and leechers — [plans/06](plans/06-resources.md)
29. ✗ A mandatory blockchain, token, currency or marketplace (rejected) — [plans/09](plans/09-decisions.md)
30. ✗ Effect Cluster as the federation protocol (rejected; a candidate inside one installation) — [plans/09](plans/09-decisions.md)

## 12. Deployment and storage

1. ✓ One-command local start, embedded SQLite, zero services — [runtime](packages/runtime/README.md)
2. ✓ The same plugins on Node, Bun and Cloudflare workerd, one SQL API — [storage-sqlite](plugins/storage-sqlite/README.md)
3. ◐ Cloudflare Workers + Durable Objects deployed with Alchemy (code ready, never deployed for real) — [deploy](deploy/README.md)
4. ◐ VPS deployed with Alchemy and systemd (code ready, never deployed for real) — [deploy](deploy/README.md)
5. ✗ AWS (deferred until Cloudflare and VPS run) — [deploy](deploy/README.md)
6. ○ Postgres and other hosted storage, chosen by advertised capability — [plans/07](plans/07-deployment-storage.md)
7. ○ Storage adapters advertise guarantees (append, CAS, leases, blobs) and a profile fails fast when one is missing — [plans/07](plans/07-deployment-storage.md)
8. ◐ Artifacts on the filesystem or SQLite; S3 and R2 pending — [artifacts](plugins/artifacts/README.md)
9. ✓ Back up and restore a whole installation as one archive — [apps/cli](apps/cli/README.md)
10. ○ Move a whole installation from local to cloud keeping every identity — [plans/07](plans/07-deployment-storage.md)
11. ○ Rolling upgrades: old workers and clients keep working through protocol negotiation — [plans/07](plans/07-deployment-storage.md)
12. ✓ A Bun-compiled binary for releases, a Node bundle for development — [apps/cli](apps/cli/README.md)
13. ○ `mao deploy plan|apply|status` — [plans/13](plans/13-cli.md)
14. ✗ Kubernetes, mandatory Postgres, Redis, VPN or cluster (rejected) — [plans/09](plans/09-decisions.md)

## 13. Security and trust

1. ✓ A repository's config, hooks and plugins load only after the user trusts it — [runtime](packages/runtime/README.md)
2. ✓ Installed plugins run isolated with exactly the files, processes, secrets, operations and network the user granted — [plugin-host](packages/plugin-host/README.md)
3. ✓ Secrets are `secret:ALIAS` references resolved server-side, never sent to clients, logs or workers — [runtime](packages/runtime/README.md)
4. ✓ A transport serves only the operations it exposes; tokens and paired devices are scoped — [transport](packages/transport/README.md)
5. ✓ Approvals cannot be forged by a plugin — [plans/18](plans/18-kernel-scope.md)
6. ✓ Destructive operations need an explicit opt-in with no default — [plans/09](plans/09-decisions.md)
7. ✓ Code mode runs in a sandbox with network denied — [codemode](plugins/codemode/README.md)
8. ○ An OS sandbox for agent shell commands — [plans/14](plans/14-gap-audit.md)
9. ○ Per-host network allow lists; worker, WASM and microVM sandboxes — [plans/08](plans/08-security.md)
10. ○ Thread content encrypted end to end on shared servers (the relay already is) — [plans/15](plans/15-inspiration.md)
11. ✗ Full hardening: non-bypassable policy for untrusted plugins, verified results from untrusted compute (deferred) — [plans/08](plans/08-security.md)

## 14. Observability and self-improvement

1. ✓ One span per operation (opt-in) and a log of guard decisions — [observability](plugins/observability/README.md)
2. ○ OpenTelemetry export — [observability](plugins/observability/README.md)
3. ◐ Analytics beyond tokens and cost: latency, failures, plugin and skill activity, dashboards — [plans/14](plans/14-gap-audit.md)
4. ◐ Run inspector (CLI and web run control); timeline and traces views are missing — [plans/14](plans/14-gap-audit.md)
5. ◐ One answer to "why did it choose this provider, worker, branch or fallback, and what did it cost" — [plans/14](plans/14-gap-audit.md)
6. ○ Reproducible run records: plugin versions, prompts, models, tool definitions, workspace revision — [plans/14](plans/14-gap-audit.md)
7. ✓ Self-improvement: friction is recorded, recurring signals become proposals, nothing changes without a person's confirmation — [self-improve](plugins/self-improve/README.md)

## 15. Ecosystem

1. ✓ Watchtower tracks competing harnesses and keeps [COMPARISON.md](COMPARISON.md) current — [watchtower](plugins/watchtower/README.md)
2. ✓ What we adopt, adapt or reject from other projects is recorded with the reason — [plans/15](plans/15-inspiration.md)
3. ✓ A documentation site generated from the registry and READMEs — [docs](docs/README.md)
4. ◐ Plugin marketplaces from git and npm (installs work; remote marketplaces untested end to end) — [plugin-manager](plugins/plugin-manager/README.md)
5. ○ A sync command that refreshes vendored DSH frontend code and reapplies patches — [plans/02](plans/02-kernel-plugins.md)
6. ○ Develop maocode through maocode (dogfooding) — [plans/14](plans/14-gap-audit.md)

## 16. Quality: tests, verification and performance

1. ✓ Every first-milestone criterion and a full "day in the life" run end to end against real processes — [acceptance](acceptance/README.md)
2. ✓ Every user-visible feature ships with tests and recorded proof (desktop and phone screenshots, CLI output) — [AGENTS.md](AGENTS.md)
3. ✓ Every claim no test proves is listed with a periodic check or manual command — [verification](verification/README.md)
4. ✓ A conformance suite every plugin and adapter runs, first or third party — [conformance](packages/conformance/README.md)
5. ✓ Agent evals comparing tool calls with code mode — [evals](evals/README.md)
6. ○ Plugin evals with cost measurement and recorded HTTP/LLM traffic — [plans/11](plans/11-feature-gap.md)
7. ◐ Startup budgets: cold start under 200 ms holds; warm start under 50 ms and idle under 50 MB only with the Bun binary; HMR under 500 ms unmeasured — [plans/03](plans/03-harness.md)
8. ○ Crash-schedule property tests and fault injection for runs — [plans/15](plans/15-inspiration.md)
9. ○ Real two-machine measurements and remote acceptance runs — [plans/17](plans/17-verification-debt.md)

## Intent check

Compared on 2026-11-24: `full.md`, `VISION.md` and `SOURCE.md` at `srnpvtyo`, then the plans, AGENTS.md, PRINCIPLES.md and the READMEs. The charter's twelve invariants are all present in [plans/00-charter.md](plans/00-charter.md); the gaps are below the invariants.

### Missing from the plans or weakened

1. **Dynamic provisioning is `MUST` and still unbuilt.** T:1113 ("another requirement … dynamic ones like boat.dev spawning micro vms") is charter P06; the user ruled on 2026-11-25 that on-demand provisioning (SSH, Docker, Firecracker, boat.dev-style microVMs) is `MUST`, built as plugins behind a `ComputeProvider` contract, so [plans/05](plans/05-execution-durability.md#fleet-must-for-provisioning-preferred-otherwise) and [plans/09](plans/09-decisions.md) now say so. No provisioning adapter exists yet (gap L8/L9, scheduled VT17).
2. **"Work super easily across remote machines" (T:1113) means the agent itself, not just its tests.** No plan or wave row says the agent loop runs on a worker (gap L12); Wave 5 covers provisioning only.
3. **Sharing agents and workers across installations** (T:2477, `MUST`) is recorded as missing (F5) but has no acceptance test: scenario 9 says "one thread and one agent", acceptance/10 shares a thread only.
4. **Multiplayer permissions and organizations** (T:1113 "multiple people … threads/projects", T:1480–1498, T:1544 "queue, steer … according to permissions"). Gaps M10 and M11 are missing and in no wave.
5. **Agent-to-agent communication** (dshfiles `agent-communication`, T:1846, T:3433). Only delegation exists; gap M9 is in no wave.
6. **Task collaboration was one of the 18 non-overlapping requirements** (R17, T:3515; T:3322–3401), but [plans/06](plans/06-resources.md) treats it as economy prose. Claiming, contribution and verification are needed with or without credits.
7. **The core contract is supposed to leave room for pools**: "every operation call carries … a slot for budget/lease context" ([plans/06](plans/06-resources.md)). `Invocation` has no such slot (gap R10). This is the one resource-sharing item that is core, not a plugin.
8. **Peer NAT traversal** (Iroh, T:2569–2609; `dsh peer add` T:2604). The relay serves phones only; peers still need a public URL and a reverse proxy.
9. **PWA and desktop** (T:1147, charter non-goal 5): no manifest, no service worker, and no wave row.
10. **Co-editing shared drafts with a CRDT where it matters** (T:1151, T:1549, T:2695) was an assistant proposal with no plan statement; the user ruled `CANDIDATE` on 2026-11-25 (leaning `MUST`, not decided), built as a plugin: decision row in [plans/09](plans/09-decisions.md), gap VT18 in [plans/14](plans/14-gap-audit.md).
11. **Durability items the user folded into "durable + distributed"** (T:2048) and the charter lists as derived: deterministic replay (T:1871), reproducible run records (T:1868), rolling upgrades with versioned protocols (T:1870), backpressure (T:1875; transport streams are still unbounded, P-2). None of them has a wave row.
12. **Several implementations of one service at once, chosen by scope** (T:2446) has no plan statement for two versions of the same plugin.
13. **DSH host compatibility surface** (profiles, YAML patches, Typert descriptors, T:74–380), React islands for DSH UI plugins (T:254–262) and the upstream sync command (T:1044–1053) have no wave row. Milestone item 6 accepts "load unmodified _or_ migrate", which matches T:2056, so only the adapter work is unscheduled.
14. **Discovery of public agents, skills, plugins and compute providers** (T:2567) is not in [plans/04](plans/04-federation-multiplayer.md).
15. **Workflow definition separate from its backend** (T:3928) and the visual inspector (T:3909) are open, but the plans have no format decision. Compositions now exist as data, so the decision is due.

### Plan statements that drift from intent or from the code

1. **[plans/14](plans/14-gap-audit.md) is stale.** Rows still marked missing are now built: MCP client and server (I8, I9), tool search and skills (H16), `operations.configure` and agent-proposed compositions (O19–O21), external hooks (O22), code mode (G18), PR steward (G12), handoff (G16), lockfile and install operations (K12, K13), backup (DP7, X-4), `plugins.create` (X-6, P-7). Its headline counts (74 done, 96 missing) understate progress.
2. **[COMPARISON.md](COMPARISON.md) "They have, we don't" is stale.** It marks subagents, web search, plan mode, prompt caching, the TUI, schedules, skills, goals, PR review, line comments and the backlog ✗; all are built. Regenerate with watchtower.
3. **[plans/README.md](plans/README.md)** still says "No package layout is committed until the architecture is reviewed", and its document list skips 12, 16 and 18.
4. **[plans/09](plans/09-decisions.md)** "Deployment" promises shipped examples for AWS, while the "AWS deployment" row says `DEFERRED`.
5. **Resource sharing went from `MUST` (first charter P07) to `PREFERRED` plugins.** The user ratified this on 2026-11-23 ("should be plugins … but yeah ideally I want them"), and the "Superseded" table records it. No drift, but it is the largest status change from the original intent and should stay visible.
6. **Security went from `MUST` (first charter P08) to `DEFERRED`** by the user on 2026-11-23. The code has since gone further than the floor (plugin isolation, trust, relay threat model, unforgeable approvals), so the charter's non-goal "not a security product in the first iterations" now undersells what exists.
7. **Four plugins have no README** (compositions, external-hooks, handoff, pr-steward), which breaks the proof-per-feature rule for documentation: this catalog links their contracts instead.

### Recommendations for plans/14 and plans/09 (not applied)

1. Applied 2026-11-25: plans/09 makes on-demand worker provisioning `MUST` (T:1113), with the fleet section of plans/05.
2. plans/14: rows for "agent loop on a worker" (L12) and "one run spans edit and remote tests" (L11) in Wave 5.
3. plans/14: a wave for M9 (agent messages), M10 (per-thread permissions) and M11 (organizations and roles).
4. plans/14: a row for the budget/lease slot on `Invocation` (R10), ahead of pools.
5. plans/14: a "task collaboration" row (claim, contribute, verify) separate from the economy (R8, T:3515).
6. plans/14: rows for deterministic replay, reproducible run records, protocol negotiation and transport backpressure.
7. plans/14: a row for peer NAT traversal (relay for installations, or Iroh).
8. plans/14: a row for the PWA manifest and service worker.
9. Applied 2026-11-25: plans/09 ruled CRDT co-editing `CANDIDATE` (leaning `MUST`); a ruling on simultaneous plugin versions per scope (T:2446) is still open.
10. plans/14: refresh the row statuses and headline counts, and the COMPARISON regeneration.
