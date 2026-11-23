# Product & Architecture Charter

**Status:** Working source of truth for architecture exploration  
**Date:** 2026-11-23  
**Audience:** Lead architect / Claude Opus / implementation agents  
**Scope:** Product intent, requirements, accepted directions, constraints, acceptance scenarios. **Not** an implementation design.

> **Reading rule:** `MUST` means non-negotiable product or architectural behavior; `DECIDED` means an accepted direction that can be revisited explicitly; `PREFERRED` means strong preference; `CANDIDATE` requires evaluation; `OPEN` is unresolved; `REJECTED` is an approach to avoid. Do not silently promote a candidate into a decision or weaken a MUST for implementation convenience.

## 1. Vision

Build a **universally pluggable, operation-driven, durable, decentralized, federated and multiplayer platform for human and agent work**, with a capable coding/multi-agent harness as its first product composition. A minimal installation should feel as fast and simple as a lightweight local coding agent; richer installations can collaborate across organizations, coordinate remote execution, share compute and authorized model capacity, automate arbitrary behavior and optionally exchange contributed resources.

The platform is **not** a monolithic agent app with a plugin API attached afterward. Its own product features are compositions of the same public primitives that external developers can use. It should not require a particular server, database, cluster, UI, transport, hosting vendor, programming language for external components, or global authority to function.

The design should optimize for **long-term correctness in realistic use cases**, not the shortest initial implementation. At the same time, avoid abstractions whose complexity cannot be justified by concrete requirements. Make strong architectural choices early when reversing them later would be expensive; defer incidental package layouts, internal algorithms and speculative features.

### Intended users and scenarios

- Individual developer running a fast local CLI, with durable threads, tools, memory and optional workspace isolation.
- Team collaborating with humans and multiple agents across threads, projects and machines.
- Independently hosted installations sharing selected agents, threads, tasks, workers and services without surrendering identity or ownership.
- Agent dynamically distributing expensive tests, builds or independent work to appropriate remote machines.
- Community members contributing compute, model capacity, agent expertise or review effort to shared tasks, with optional reciprocity/accounting.
- Operators customizing any default behavior through installed plugins, declarative compositions and automations rather than maintaining forks.

## 2. Foundational invariants

### P01 — Universal operations (`MUST`)

**Every externally meaningful application behavior is invoked through a typed, discoverable, configurable operation.** This includes reads (`threads.list`), writes (`threads.create`), UI interactions, agent actions, model routing, file operations, resource allocation, plugin installation and administrative actions. Default behavior is itself an operation implementation. Callers invoke a stable contract rather than directly binding to a particular implementation.

Plugins and user configuration can **replace, decorate, intercept, guard, branch, sequence, parallelize, retry, cache, observe or otherwise compose** operations, with predictable scope and ordering. Operation results, errors and streams must remain contract-compatible or be explicitly versioned. A UI button, CLI command, agent, remote peer and automation should be able to invoke the same configured behavior where authorized.

**Operation** is the proposed universal term (`DECIDED` direction, naming still revisitable). A **workflow** is an operation composed of steps; an **automation** binds a trigger/condition to invoking an operation or workflow. These must not become incompatible execution universes.

The universal model applies at meaningful behavior boundaries, **not every private helper function**. Local read operations must not incur mandatory remote RPC, durable workflow persistence or graph-interpretation overhead. Cache or compile compositions when useful. An operation may be direct, composed, durable, distributed, streaming or reactive according to policy and capability.

### P02 — Universal pluggability (`MUST`)

Every application capability is a replaceable plugin, including the agent loop, sessions, memory, multiplayer, durability, storage, VCS isolation, scheduling, remote execution, networking, security policies, model providers, automations, CLI, TUI and web frontend. First-party plugins use the same public extension API as third-party plugins. Plugins can contribute operation contracts, implementations, extensions, triggers, conditions, policies, UI and integrations.

The irreducible bootstrap/kernel may provide only the machinery necessary to load, resolve, compose, scope, invoke and manage plugins and contracts. Avoid privileged business features hidden inside it. Even plugin discovery, loaders, configuration formats and HMR strategies should be replaceable where bootstrap constraints permit.

Support scoped configuration and multiple implementations simultaneously (for example per installation, organization, project, user, thread, agent or operation), with deterministic precedence. Enforced security boundaries cannot be bypassed by less-trusted scopes or plugins.

### P03 — Independent federation and resource portability (`MUST`)

Independent installations must be able to discover, authorize, share and consume selected agents, threads, tasks, compute and services. No mandatory globally centralized server, identity authority, database, coordinator or trusted cluster. **Federation and P2P are complementary**, not mutually exclusive: peers may connect directly or via optional relays; hosting and authority are resource-scoped.

Stable resource identities must not depend on their current host address. Identity, hosting, discovery, authorization, replication and execution placement are distinct concerns. Individual resources may have authoritative writers, replicas or mergeable state according to consistency needs. Avoid forcing all mutable state into CRDTs or all participants into one consensus group.

An installation must work alone and later connect to peers. Full offline collaborative merging is **deferred**, but should not be made impossible by unnecessary identity coupling.

### P04 — Durable, correct execution (`MUST`)

Long-running operations/workflows must survive process crashes, restarts, disconnections, deployment and worker loss; preserve sufficient execution history and checkpoints; and support resumable waits, timers, cancellation, retries, deduplication, timeouts and version-aware recovery. Explicitly distinguish state-transition guarantees from arbitrary external side effects: use idempotency, fencing, leases and reconciliation rather than promise universal exactly-once effects.

Durability implementations and their persistence dependencies are plugins. A simple local query does not need to be persisted as a durable workflow merely because durable workflows exist. Distributed workflows must account for partitions, stale owners and resource-specific consistency requirements.

### P05 — Multiplayer with general principals (`MUST`)

Humans, local agents, remote agents, bots, services, external assistants, webhooks, MCP callers and automations are all possible authenticated participants (**principals**). They can communicate, collaborate, delegate and invoke permitted operations across independent installations. Identity, authorization, provenance and causal correlation follow delegated actions. Sharing a resource never implicitly shares underlying credentials or unrelated resources.

### P06 — Distribution and performance-aware placement (`MUST`)

Work can run locally, on a known remote machine, or on dynamically provisioned workers. A single logical agent/thread may execute editing on machine A and run tests/builds/subtasks on B/C, including on-demand test sharding. Workload placement must consider transfer cost, data locality, cache, machine capabilities, isolation, trust, cost and expected latency. **Remote execution should be transparent where possible, but not used when it worsens the experience without other benefits.**

Use incremental/content-addressed workspace snapshots, dependency caches and reusable artifacts where appropriate; preserve uncommitted changes. Never assume remote tests can access the same filesystem without synchronization. Maintain correct ownership for mutable VCS workspaces and integrations.

### P07 — Resource sharing and allocation (`MUST`)

Support advertising, discovering, authorizing, reserving, leasing, consuming, revoking and metering resources across individuals, teams and independent installations. Resource types include CPU/RAM/GPU, model/API capacity, storage, tools/services, agents and human contributions. Different resource types retain their own semantics; do not pretend a token, CPU-second and code review are identical.

Policies may express full or partial contribution, per-user/team grants, fixed or percentage budgets, one-off or recurring allowances, concurrency/semaphores, fair share, priorities, idle-only availability and owner preemption. Model usage accounting must distinguish measured API usage from estimated or opaque subscription quotas. Pool only access allowed by provider terms; do not assume personal subscriptions can be shared, resold or automated.

Optional reciprocity, credits, contribution receipts, barter, sponsorship or marketplaces are **plugin side projects** (`PREFERRED` extensibility, not a mandatory economy). No mandatory blockchain, global currency or global ledger. Fraud prevention and verifying external compute results remain explicit design concerns.

### P08 — Security and isolation (`MUST`)

Configurable trusted and sandboxed plugin modes, delegated capabilities, scoped permissions, secret isolation, resource budgets, execution containment and auditing. Policy and sandbox implementations should be pluggable, but enforcement must remain anchored in a trusted boundary; an untrusted plugin cannot remove its own constraints. Sharing compute with strangers has meaningful code/data exposure risks; protect owners and consumers independently.

### P09 — Dynamic lifecycle (`MUST`)

Install, enable, disable, update, unload and replace plugins while running where feasible, with dependency validation, deterministic resolution, scoped generations, graceful draining, rollback and explicit handling of active operations. Avoid corruption or silent behavioral changes to in-flight durable workflows when definitions change.

### P10 — Portability and operational simplicity (`MUST`)

Fast, low-resource, zero-external-service local operation; optional local SQLite/filesystem persistence; optional hosted Postgres/DO/other backends; optional coordination layers and remote workers. Deploy across laptops, small devices, VPS, AWS and Cloudflare-compatible environments using suitable adapters. The local CLI must not require Alchemy, a cluster, Postgres, Redis, VPN or a running web server. Cloudflare runtimes must not be assumed to support arbitrary OS processes or full Node behavior.

One-command start and straightforward configuration, enrollment, backup, export/import, upgrade and migration are product expectations. Optimize idle memory, cold/warm startup, local operation overhead and UI responsiveness; benchmark rather than assert unverified numbers.

### P11 — Open interoperability (`MUST`)

Versioned contracts and protocols across process, machine and language boundaries. **Effect-native TypeScript is first-class** (`DECIDED`), exposing Effect rather than hiding it behind a weaker custom Promise abstraction. A Promise adapter is optional (`OPEN`). WASM and Lua are desired plugin paths (`DECIDED` direction), subject to appropriate capability/ABI boundaries. Language-neutral remote components must be possible. Maintain best-effort DSH/Cordis compatibility with explicit conformance tests and a migration skill for unsupported cases; avoid permanent architectural compromises to imitate every legacy semantic.

### P12 — Observability and verifiability (`MUST`)

Consistent identities, structured events, execution traces, logs, resource/cost attribution, run inspection and debugging across plugins, workflows and remote workers. Testable contracts, conformance suites, simulated failures, compatibility fixtures, security tests and reproducible performance benchmarks. Workflows should be inspectable, retryable, pausable/resumable and explain why a trigger, guard, routing or allocation decision occurred.

## 3. Product capability inventory

All capabilities below are required in the **product ecosystem**, but each is delivered by plugins and need not load in the minimal profile. Preserve and improve working implementations from `astahmer/dshfiles` where justified. **The repository must be audited** to confirm exact current behavior, code quality, portability and missing functionality; this charter does not claim a completed code audit.

| Domain | Expected capability |
|---|---|
| Agents | Named/configurable agents, agent loops, subagents, delegation, background execution, role-specific prompts, multiple providers and accounts |
| Models | Model picker, reasoning effort, fallback chains, account routing, capacity pooling, budgets and usage attribution |
| Threads/sessions | Persistent history, search, branching where appropriate, queue/steer, attachments, session CLI tools, export/import and federation |
| Run control | Streaming, cancellation, pause/resume/skip/retry, approval gates, crash recovery, run inspector and traces |
| Collaboration | Human/agent multiplayer, shared/private resources, communication channels, inboxes, mentions and cross-installation sharing |
| VCS/workspaces | Git/JJ isolation, per-agent/thread workspaces, integration queue, conflicts, recovery, workspace transfer and snapshots |
| Memory | Existing OptMem concepts, personal/team/project memory, append-only history, bounded summaries, search and memory inspector |
| Work management | Native backlog, Kanban, task status, assignees, thread/agent links, GitHub/Linear integration and external task claiming |
| Tools and extensibility | Tools, MCP, skills, plugin registry/discovery, configurable hooks/operations, usage tracking, hot reload and migration tooling |
| Interfaces | CLI, TUI, Foldkit-based web UI, SDK, APIs, optional ACP/other agent protocols, responsive cached navigation |
| Automation | Event/schedule triggers, conditions, branching, composed actions, approvals, timers, durable waits, retry, compensation, history |
| Compute | Worker daemons, machine discovery, provisioning, capability advertisement, resource pools, scheduling, remote builds/tests, sharding and caching |
| Resources | Model capacity pools, compute/storage/service sharing, grants, leases, metering, contribution receipts and optional reciprocity |
| Files/artifacts | Attachments, content-addressed blobs, cache, sharing, provenance and access controls |
| Administration | Identity, organization/project scopes, policies, secrets, permissions, configuration, deployment and migration |
| Analytics | Tokens, costs, latency, failures, resource usage, plugin/skill activity, budgets and dashboards |

## 4. Universal operation/workflow/automation semantics

### Single conceptual model (`MUST`)

- **Operation:** Named, typed behavior with inputs, outputs, errors and optionally streaming results. May be pure, effectful, local, remote or composed.
- **Composition:** A configured plan connecting operations, including before/after/around behavior, guards, branches, sequential/parallel steps, fallback and result transformation.
- **Workflow:** A composed operation, potentially long-running and durable, that can be invoked directly from any authorized interface.
- **Automation:** A binding of `WHEN` (event/schedule/signal), optional `IF` conditions and `THEN` operation/workflow invocation; may include additional outcome handling.
- **Run:** A concrete invocation with actor, scope, inputs, version, policy, history, outputs and state.
- **Activity:** An independently schedulable step where useful.
- **Signal:** External input to a waiting run.

The above are **semantic concepts**, not mandated classes, folders or APIs. Favor existing Effect capabilities when they fit; do not reinvent them for branding.

### Example: fetching threads

A thread list UI invokes the configured `threads.list` operation, rather than importing a concrete repository function. The default implementation may query local state. Installed plugins or scope-specific configuration may filter, sort, enrich, cache or federate results. CLI, UI, agents and SDK consume the same contract. The fast local case remains cheap.

### Example: creating a thread

A New Thread button invokes `threads.create`. The default may validate access and create the thread. A configured composition can additionally choose an agent/model, provision a JJ workspace, reserve compute, attach memory, send notifications or require approval. Callers need not change. The contract and security invariants still hold; transactional or compensating behavior is explicit.

### Example: event-driven work

`WHEN` a GitHub issue receives `auto-fix`, `IF` policy and budgets permit, invoke a workflow that selects an agent, creates an isolated workspace, implements the fix, distributes tests, requests human/agent review and creates a PR. The same workflow can also be called from CLI, an agent, an API or another workflow.

### Essential composition semantics to design carefully

Deterministic ordering and conflict resolution among multiple extensions; scoped override precedence; contract compatibility; authorization that cannot be bypassed by user overrides; atomic commit versus best-effort after-effects; retries and side-effect deduplication; workflow version pinning/migration; trigger loops; subscription durability; streaming/cancellation/backpressure; observability; local fast path. These are required **design outcomes**, not prescriptions for a particular middleware engine.

## 5. Technology and design decision register

| Topic | Status | Direction and rationale |
|---|---|---|
| Product | `DECIDED` | Agent harness first; reusable plugin/operation runtime underneath, without speculative generic-platform detours |
| Core programming model | `DECIDED` | TypeScript + Effect; expose Effect directly to native plugins |
| Plugin model | `MUST` | Everything application-level pluggable; first-party and third-party parity |
| Universal operation model | `MUST` | Every meaningful behavior is an overridable/composable operation |
| Federation | `MUST` | Independent installations, P2P-capable, resource-scoped authority; no mandatory global coordinator |
| Frontend | `PREFERRED` | Foldkit; selectively reuse DSH frontend assets/logic; frontend itself a plugin |
| Deployment | `PREFERRED` | Alchemy for cloud infrastructure provisioning; not a dependency of local startup |
| Native transport | `CANDIDATE` | Iroh for P2P/NAT traversal/relays; browser/serverless transport alternatives required |
| Identity | `CANDIDATE` | ATProto-inspired portable cryptographic identities; ATProto integration optional, not a wholesale dependency |
| Authorization | `CANDIDATE` | UCAN-style delegated capabilities; verify suitability and revocation story |
| Artifacts | `PREFERRED` | Content-addressed snapshots/blobs and incremental transfer |
| Distributed builds/tests | `CANDIDATE` | REAPI-compatible execution/caching; evaluate rather than rebuild prematurely |
| Distributed entities | `CANDIDATE` | Effect Cluster plugin, not universal federation substrate |
| Durable workflow backend | `CANDIDATE` | Effect Workflow and other compatible implementations |
| Local storage | `PREFERRED` | SQLite/files; no mandatory Postgres or Redis |
| Hosted storage | `OPEN` | DO storage, Postgres and other plugins by capability, not false universal SQL assumptions |
| Plugin languages | `DECIDED` direction | Effect-native TS first; WASM and Lua extensions; language-neutral remote contracts |
| Promise API | `OPEN` | Optional fallback, never first-class over Effect |
| Legacy compatibility | `DECIDED` | Best-effort DSH/Cordis adapter plus migration skill and conformance tests |
| VCS | `PREFERRED` | Reuse existing JJ coordinator and offer Git/JJ plugins; preserve workspace isolation semantics |
| Security | `DECIDED` direction | Trusted and sandboxed modes, pluggable policy with non-bypassable trusted enforcement |
| Optional economy | `PREFERRED` extension | Contribution receipts, reciprocity, credits/exchange as plugins; not core dependencies |
| Folder organization | `OPEN` | Leave to implementation agent; organize by cohesive plugin/capability, avoid mandatory `interfaces/` silo |
| Offline multiplayer merge | `DEFERRED` | Keep future option, not initial optimization target |

### Explicitly rejected assumptions

- `REJECTED`: one global authority, mandatory central cluster or mandatory federation server.
- `REJECTED`: mandatory Postgres/Redis, Effect Cluster, always-on server, VPN or cloud infrastructure for a local CLI.
- `REJECTED`: every local operation paying durable/RPC/distributed orchestration overhead.
- `REJECTED`: forcing every resource into CRDTs, global event sourcing or distributed shared memory.
- `REJECTED`: automatically distributing tiny tasks when it makes them slower.
- `REJECTED`: strict legacy compatibility at the expense of architecture.
- `REJECTED`: a mandatory blockchain, token, marketplace or speculative economic mechanism.
- `REJECTED`: excessive DDD/hexagonal layers, arbitrary folder taxonomies or reinventing Effect primitives without demonstrated benefit.
- `REJECTED`: assuming arbitrary external side effects are exactly-once or untrusted compute can be made trustworthy by identity alone.

## 6. Acceptance scenarios

These are behavioral architecture tests, not an implementation schedule. Each should eventually have an automated or repeatable demonstration.

1. **Minimal local:** Start a working agent CLI with embedded persistence and no external services, fast startup and low idle resource usage; no federation or UI plugin required.
2. **Universal reads:** Replace/enrich `threads.list` via a plugin; the existing UI/CLI callers receive configured output without modification; local execution stays efficient.
3. **Universal writes:** Customize `threads.create` with permission checks, agent selection and workspace creation; failure semantics and rollback/compensation are visible and correct.
4. **Plugin parity:** Third-party code can replace a first-party implementation using the same public contracts, without patching the kernel.
5. **Independent federation:** Two separately operated installations share a selected thread and agent without merging databases or surrendering ownership.
6. **Portable resource identity:** Move a resource from local to hosted infrastructure without changing its stable identity or breaking authorized references.
7. **Cross-installation principals:** A human, local agent, remote agent and webhook/MCP principal can each initiate permitted actions with traceable provenance.
8. **Distributed agent work:** A thread develops on machine A and runs appropriately sharded tests on B/C, using synchronized workspace snapshots; scheduler chooses local when remote is slower.
9. **Dynamic compute:** An ephemeral worker joins, executes authorized tasks and disappears; leases and recovery preserve correct outcomes.
10. **Durable workflow:** A triggered workflow waits for approval, survives coordinator restart and resumes without duplicating committed side effects.
11. **Resource pool:** A team member contributes limited idle CPU; another consumes it under quotas, permissions, metering and owner-preemption rules.
12. **Model capacity pool:** Authorized team API capacity is allocated with per-provider concurrency, recurring budgets and accounting without revealing underlying credentials.
13. **Task swarm:** Several participants contribute model capacity, compute, agent work and review to one task; progress and contributions are verifiable; no credits required.
14. **Plugin HMR:** Replace an operation/plugin generation while an existing run is active, without corrupting state or silently changing pinned workflow behavior.
15. **Compatibility:** Import or operate representative existing dshfiles sessions/tools/plugins through direct reuse, adapters or a documented migration skill.
16. **Cross-platform deployment:** Compose a local profile, a VPS/cloud profile and a Cloudflare-compatible control-plane profile using appropriate storage/compute adapters.
17. **Security:** An untrusted plugin cannot bypass its own sandbox or access unrelated credentials merely by changing operation configuration.
18. **Observability:** Explain, from traces/history, why an operation chose a provider, worker, guard branch or fallback and what it consumed.

## 7. Design constraints and tradeoffs

- **Correctness before shortcuts:** Do not adopt a centralized global authority merely because it is easiest to prototype; do not impose unnecessary decentralization complexity on isolated local operations either.
- **No speculative framework:** Requirements must be grounded in the scenarios above. DDD aggregates, ports/adapters, actor systems and service registries are tools, not mandatory organizational patterns.
- **No false portability:** Cloudflare Durable Objects, local OS processes and remote microVMs have different capabilities; model them honestly.
- **No false performance:** Transparent distribution is a user-experience goal, not a guarantee that remote execution equals local latency. Benchmark, cache and choose placement adaptively.
- **No false security:** Shared compute and model capacity create trust, provider-terms and data exposure issues. Explicit policies, isolation and secret boundaries are necessary.
- **No forced monolith:** Plugin contracts and lifecycle must permit replacing the frontend, CLI, VCS, durability, agent loop and storage independently.
- **No premature directory design:** Implementation agent proposes structure after repository audit and contract design. Prefer cohesive plugin modules; introduce domain/hexagonal layering only where boundaries justify it.

## 8. Open architectural questions

Do not silently settle these in implementation. Investigate and recommend with evidence:

1. What is the smallest viable operation kernel and what is genuinely bootstrap-critical?
2. How are operation overrides, extension ordering, scoped configuration and version compatibility resolved deterministically?
3. Which identity/resource addressing model best supports portable private resources and independent federation?
4. How do authority transfer, replication, leases/fencing and partitions work for mutable resources without a global cluster?
5. What transport protocol and discovery mix is best across native peers, browsers, serverless and restricted networks?
6. Which parts of Effect Cluster/Workflow should be reused, and where would coupling conflict with portability?
7. What storage capability interfaces are actually necessary (append, CAS, transactions, leases, blobs, indexing), and what guarantees can each backend provide?
8. How should plugin sandboxing and cross-language ABI work for TypeScript, WASM and Lua?
9. How should a distributed execution planner estimate cost/latency, synchronize uncommitted work and validate results?
10. How should model capacity sharing respect provider rules, opaque quotas and recurring allocation policies?
11. How can agents safely generate, test and activate plugins/automations with appropriate approval?
12. Which current dshfiles components should be reused, adapted, redesigned or dropped after an actual code audit?
13. Which measurable startup, memory, operation latency and recovery SLOs are realistic on representative hardware?
14. Which capabilities require first-class support in initial contracts versus can safely remain optional future plugins?

## 9. Instructions for Claude Opus / lead architect

Treat this charter as authoritative **for goals and status-marked decisions**, not as a mandate to implement every candidate technology. Review `astahmer/dshfiles` and the relevant Foldkit, Effect and networking ecosystems before proposing a concrete architecture. Challenge inconsistencies, unjustified complexity and mistaken technical assumptions. Do not quietly reinterpret hard requirements or present hypotheses as verified facts.

**First deliverables, without implementation:**

1. **Requirements matrix:** Map every MUST and acceptance scenario to proposed components/contracts, with gaps and contradictions.
2. **Architecture proposal:** Minimal kernel, operation composition, plugin lifecycle, resource/federation boundaries, durability and execution models, described at the contract level rather than folder-by-folder.
3. **Tradeoff analysis:** Compare credible alternatives for the high-risk decisions, with reasons and migration implications.
4. **Repository reuse audit:** Identify existing dshfiles features and code worth preserving, adapting or replacing; do not claim this is complete without examining the repository.
5. **Decision requests:** Surface only unresolved choices that materially change architecture; give recommended defaults and consequences.
6. **Validation plan:** Sequence executable spikes/acceptance scenarios that de-risk the hardest assumptions, especially universal operations, independent federation, hot replacement, durable recovery and transparent distributed tests.

**Do not begin implementation or commit to package layout until the architecture has been reviewed.**

---

### One-sentence north star

**The same configurable, plugin-defined operation system should power a tiny local coding-agent CLI and a federated network where humans and agents collaborate, automate work, and securely share compute and model capacity—without changing the underlying application model.**
