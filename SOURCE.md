# SOURCE.md — Conversation source and decision provenance

> **Purpose:** Companion source material for `VISION.md`. This preserves the chronological development of the product vision, the user's own language where available, the motivations behind architectural choices, and the distinction between requirements, decisions, proposals, and unresolved questions.
>
> **Fidelity:** This is **not a complete verbatim export**. User messages quoted below are transcribed from conversation context available to the assistant. Assistant responses are condensed reconstructions of their substantive content, not verbatim quotations. Some earlier exploration is available only through a conversation summary and is marked as such. Do not attribute reconstructed wording to the user. For normative requirements, `VISION.md` is the consolidated charter; use this file to understand provenance and intent. If they conflict, ask the user rather than silently deciding.
>
> **Context:** Discussion of a next-generation replacement/evolution of [`astahmer/dshfiles`](https://github.com/astahmer/dshfiles), around November 21–23, 2026. The user's priorities are architectural correctness, plugin-first design, long-term portability, low overhead, pragmatic reuse, and avoiding decisions that are convenient now but become structural debt.

## Reading guide

- **USER (verbatim):** Direct user wording visible in the conversation.
- **ASSISTANT (reconstructed):** Substantive recommendations or decisions made in the dialogue, paraphrased rather than quoted.
- **STATUS:** `MUST` = user hard requirement; `DECIDED` = accepted direction; `PREFERRED` = favored but revisitable; `CANDIDATE` = technology to evaluate; `OPEN` = unresolved; `REJECTED` = disfavored approach.
- A recommendation by the assistant is **not automatically a user-approved decision**. Explicit user acceptance or repeated endorsement is stronger evidence.

---

# Part I — Earlier exploration (reconstructed from conversation summary)

## 1. Starting point: DSH, Cordis, Foldkit and reusable architecture

**USER intent (summary, not verbatim):** Investigate DeepSeek Harness (DSH) built on Cordis, the boundaries between Cordis and DSH, alternate Cordis implementations, how to preserve DSH compatibility while rebuilding parts of the host, and whether to use Foldkit for a new frontend. Explore Go/Rust/Gleam/Elixir/TypeScript+Effect for the kernel and distributed processes.

**ASSISTANT (reconstructed):** Suggested a new Cordis-inspired plugin kernel rather than a slavish clone. Preserve best-effort DSH compatibility through an adapter that can embed actual Cordis where necessary. Use native typed/versioned service contracts, selectively vendor DSH-specific frontend infrastructure, and keep framework runtime singletons as dependencies. Favor TypeScript+Effect for interoperability and implementation velocity; borrow BEAM supervision/actor concepts where helpful. Go/Rust only for selective bottlenecks supported by benchmarks.

**Motivation:** Existing DSH and dshfiles capabilities should not be lost, but compatibility must not constrain the new design. Plugin extensibility, dynamic lifecycle and a fast frontend are central.

**STATUS:** `DECIDED` TS+Effect as primary direction; `DECIDED` best-effort DSH compatibility; `PREFERRED` selective reuse; `CANDIDATE` Cordis adapter; `OPEN` exact compatibility surface.

## 2. Distribution, fleets and heterogeneous execution

**USER intent (summary):** Support personal Mac, VPS, Raspberry Pi, and dynamically spawned microVMs (e.g. boat.dev), potentially multiple machines in the same workflow; multi-user/multiplayer from the beginning.

**ASSISTANT (reconstructed):** Proposed remote worker daemons, authenticated outbound connectivity, optional provisioning adapters, scheduler and execution placement plugins. Effect Cluster can serve an installation's distributed runtime, but should not be mandatory. Distinguish resource identity from physical placement. Retain existing JJ workspace isolation and one-writer coordination where appropriate.

**STATUS:** `MUST` distribution and multiplayer; `MUST` no fixed compute topology; `CANDIDATE` Effect Cluster.

## 3. Minimal deployment and durability without infrastructure lock-in

**USER intent (summary):** Extremely easy installation and fast startup, Pi-like ergonomics and Cloudflare Durable Objects deployment. No hard PostgreSQL dependency. Durability and distributed operation are hard requirements, but implementation is replaceable. Preserve the best of `astahmer/dshfiles`, including CLI, sessions, OptMem, JJ coordinator, communication tools, run inspector, backlog, analytics, provider support and other working capabilities.

**ASSISTANT (reconstructed):** Proposed local/embedded profiles (files/SQLite), optional PostgreSQL, Cloudflare Durable Objects and Effect Cluster adapters, and optional durable workflow engines. Cloudflare Workers/DO can host a control plane, but arbitrary OS subprocesses need compatible external execution workers. Suggested aspiration-level performance goals: near-instant CLI, low idle memory, cached thread switch under ~50 ms, zero mandatory external services. These are goals, not measured guarantees.

**STATUS:** `MUST` zero mandatory external services; `MUST` durable/distributed capability; `MUST` fast lightweight local path; `CANDIDATE` storage and coordination technologies.

---

# Part II — User hardens the requirements (November 21)

## 4. Everything must be a plugin; Alchemy; languages; product scope

**USER (verbatim):**

> Again, a hard requirement is that everything must be a plugin and replaceable/pluggable/customizable
>
> Ok for durability/multiplayer/vcs isolation and other stuff from current dshfiles/foldkit frontend and even maybe the CLI to be plugins if that makes sense
>
> Regarding the deployment etc we will use alchemy, that makes it super easy to swap from cf to AWS or a vps etc. On for the additional requirements tho from a quick read it seems a lot of these are derived of "durable" and "distributed" which are already hard requirements. We need the full exhaustive and deduplicated list of requirements.
>
> Regarding the questions: not sure what the 1st question for the installation topology means/is.
>
> Offline collaboration doesn't seem like somth we should focus much on for now, we can keep it in mind tho
>
> For the plugin API I feel like both ts + wasm (so any lang could work?) could be nice. Also lua.
>
> For the security model idk maybe we could do both trusted / sanbox through another plugins, same for workspace mobility and durability. We should target a best effort dsh compat and a skill to migrate w/e doesn't instantly work.
>
> For the product scope, idk, given everything I said earlier which fits best?
>
> Tldr is gleam or effect+cluster better for us? Btw foldkit is joining effect soon.

**ASSISTANT (reconstructed):** Established the idea of a minimal plugin kernel: service contracts, composition, dependency resolution, invocation and lifecycle, with AI/domain/UI/CLI/storage/networking/durability/security as replaceable plugins. Recommended TS+Effect rather than Gleam/BEAM for DSH reuse, JS ecosystem, Cloudflare portability and Foldkit convergence; Effect Cluster remains optional. Suggested TS-native plugins, WASM via a portable ABI (not automatically arbitrary language interoperability), and Lua for lightweight scripting. Use Alchemy for deployment provisioning, while runtime/storage semantics remain adapter responsibilities. Recommended an agent harness product built on a reusable general-purpose plugin runtime, rather than a speculative generic platform. Defined 13 architectural invariants and a separate inventory of required product capabilities. Clarified centralized vs P2P vs federated installation topology, initially favoring centralized logical authority; user subsequently rejected that as a long-term default.

**Important nuance:** Replaceable security *policy* does not mean an untrusted plugin can bypass the enforcement boundary protecting its host.

**STATUS:** `MUST` universal pluggability; `DECIDED` Alchemy; `DECIDED` Effect-native TS; `PREFERRED` WASM and Lua; `DECIDED` best-effort DSH compatibility plus migration skill; `DECIDED` offline collaboration not near-term priority; `DECIDED` product scope as harness on reusable runtime.

## 5. Reject centralized topology; federation + P2P + portable identities

**USER (verbatim):**

> Regarding the installation topology I don't think a centralized logical authority is good long term. Again, any decisions that is easy now but becomes debt later is wrong. We should always strive to pick the best solution even if it needs more effort upfront, as long as it matches real world use case and is definitely the best overall solution for us. So should we pick peer to peer or federated ? Mirror atproto ? Mirror torrents ? Mirror iroh? Somth else entirely? Let's think of what's best for us
>
> Regarding the folder organization, let's leave that for later, an agent will make it however it feels best. Tho feel free to give me some suggestions. The current one sucks with the interfaces folder. We need to think plugin first. Maybe DDD or hexagonal IF that is justified but no bullshit and over engineering allowed.
>
> Regarding this: Should users be able to share individual agents, threads or workers across independent installations? Definitely yes, that's also part of the multiplayer story imo
>
> Should the native plugin API expose Effect directly or hide it behind our own abstractions? Yes that's fine, that will force everyone to use and make better software, maybe we could have a promise api but that wouldn't be the first class experience, more the fallback IF we make it (keep in mind)

**ASSISTANT (reconstructed):** Revised topology to **federated, P2P-capable, resource-scoped authority**, not one global central cluster and not necessarily a fully leaderless P2P network. Each independent installation can host resources, share them, replicate selected data and use other installations' compute. Authority can be scoped to individual threads, workspaces, resource owners and other consistency domains. Borrow ATProto-style portable identity and separation of identity from hosting; Iroh-style native peer connectivity, relays and discovery; BitTorrent/content addressing for artifacts; Git/JJ history; CRDTs only where concurrent merges make sense; exclusive ownership and fencing for nonmergeable operations. Effect Cluster remains one optional *intra-installation* coordination implementation, not the federation protocol. UCAN was suggested as a candidate for capability delegation; neither Iroh nor UCAN is a mandatory settled choice. HTTP/WS/WebTransport adapters matter for browser/serverless environments. No obligatory blockchain, consensus network, global scheduler or universal CRDT.

**Assistant recommendations on code organization:** Group by plugin/capability, colocate contracts/implementation/tests, use DDD and hexagonal boundaries only where they solve real consistency or adapter problems. **Do not lock in a folder tree.** Expose Effect directly to native TS plugins; Promise API, if provided, is secondary; portable protocols must remain accessible from other languages.

**STATUS:** `MUST` independent installation sharing (agents, threads, workers); `MUST` no mandatory global authority; `DECIDED` federated/P2P-capable direction; `DECIDED` first-class Effect API; `PREFERRED` resource-scoped authority; `CANDIDATE` Iroh, UCAN, ATProto integration; `OPEN` exact federation/identity protocol.

## 6. Distributed work, resource pools, reciprocal exchange, multiplayer agents and automations

**USER (verbatim):**

> Ok and another thing that would be nice would be a way to distribute the work across multiple remote like an agent thread could indeed already work on a remote machine (statically know or dynamic spawned) but also maybe multiple? Like the work itself could be done on machine A and tests could be ran on machine B ? Does that make sense ? Could that be useful? Could we make it while keeping the whole process invisible and as fast as local/same machine? If that's not better perf wise then forget about it but im guessing we could even do stuff like test sharding in ci but happening on demand by an agent on different machine and just some tests etc.
>
> Another thing that I'd love to have is a way to share compute like darkbloom.dev and cocore (atproto stuff) but for any compute like running tests etc. A team could share their machine in a pool, maybe with tailscale (or maybe with somth else like tailcat or w/e similar/better opensource stuff exists)
>
> Similarly, id love to have a way to share tokens. That could be similar to the machine pool but done on accounts pooling so we could have DeepSeek api keys or Claude subs on a team pool and either give it fully or just a limit of % of usage with a semaphore mechanism so only 1 person uses 1 acc at once (easier to track % consumption I guess?) or we could give all or an amount of usage to all or a single user, either once or a recurring amount (per week etc). Lots of stuff to think about there. Ah, one more thing I'm thinking about is the staking mechanism for AVAX for example that makes me think we could trade compute for tokens for people, like they could give either some usage (cpu+ram for X minutes/hours etc) of their machine and get rewarded with tokens (people with good machine but not enough tokens) or the opposite, give % of Claude code sub and get access to other people machine to run ur own stuff if u have too many tokens but not enough compute. That's more of a plugin side projects but still I want us to think about it.
>
> Regarding the multiplayer stuff, the "players" could be either humans or other agents btw! (From other threads, from an API hitting some kind of web hook, or MCP events, or OpenClaw/grok bot/openai dots etc..)
>
> And ofc we should have first class automations  (whenever X happens then if Y is ok then do Z)
>
> Ah and thinking of torrents I'm thinking the concept of seeders/Leechers could apply to the tokens/compute sharing stuff and maybe also to tasks! Like imagine if I had somth kind of ticket from linear or gh issue or w/e and I need some people to help me finish the tasks by either giving me compute or tokens and in exchange I must do the same to get rewarded so I can ask for more later. A win-win situation basically.

**ASSISTANT (reconstructed):** Proposed distributing independent activities from a single logical agent run across multiple workers, e.g. edits on A, tests on B, integration tests on C, builds in ephemeral VMs. Use snapshotting of uncommitted workspace state, content-addressed transfer, remote caching and intelligent test sharding. Evaluate Bazel Remote Execution API (REAPI), Nix, sccache, Ray, etc. Placement must be **performance-aware**: local operations stay local if remote latency and transfer cost outweigh benefit; remote execution is not automatically faster.

Suggested a unified **federated resource-sharing model** rather than separate bespoke systems for CPU, GPU, model accounts, storage, agents, services and human work. Resource contracts cover ownership, availability, capacity, permissions, limits, leases, allocation, consumption accounting, revocation and optional compensation. Compute pools could use Iroh or optional Tailscale/Headscale/NetBird/Nebula networks. A VPN solves connectivity, not authorization or sandboxing.

For model capacity, distinguish API tokens/cost from opaque subscription quotas. Support per-user/team allocations, one-time or recurring grants, exclusive or concurrent leases, owner priority, and quotas. Keep credentials at the owner or gateway; account sharing/resale must comply with provider terms. A semaphore is an optional policy, not universal. Proposed optional resource reciprocity/credits/trading plugins inspired by torrents or staking, without mandatory blockchain. Third-party compute needs verifiable receipts, isolation and trust safeguards.

Tasks from GitHub/Linear/native backlog can be shared, claimed, decomposed, funded with resources, executed by humans/agents and verified. Torrent analogies: seeders contribute resources, leechers consume, swarms collaborate, pieces are work units/artifacts, ratios may inform fair-share. Do not assume task outputs are as easily verifiable as hashed file chunks.

Defined multiplayer principals broadly: human, agent, external assistant, webhook, MCP integration, service, automation, worker. Proposed first-class WHEN/IF/THEN automations, with durable execution, cancellation, retries, budgets, human approvals, event sources, inspection and distributed orchestration. Consolidated 18 requirements in the prior response.

**STATUS:** `MUST` human and agent multiplayer; `MUST` first-class automations; `DECIDED` resource sharing and distributed workload capability as major goals; `MUST` performance-aware execution; `PREFERRED` generic resource/lease/accounting contracts; `CANDIDATE` REAPI, Iroh, VPN transports; `PREFERRED` optional reciprocity economy; `OPEN` metering, pricing, verification and specific protocols.

---

# Part III — Workflows and universal operations (November 23)

## 7. Request for a recap of automation/workflow decisions

**USER (verbatim):**

> Tell me everything u understood from the automations/workflows stuff we agreed on

**ASSISTANT (reconstructed):** Summarized first-class pluggable automations: WHEN event/schedule, IF composable conditions, THEN actions or long-running workflows. Triggers from time, Git/JJ, threads, agents, webhooks, MCP, external services, workers, quotas and resource events. Workflows compose activities, waits, signals, human approvals, branches, parallel execution, retries and compensations. Durable across crashes, restarts, disconnections, remote worker loss and long waits. Workflow engines, schedulers, policies and persistence must remain replaceable. Humans, agents, services and automations can all participate. Distributed workflows can reserve shared compute/model capacity, invoke remote execution and release resources. Use existing dshfiles Queue/Steer/Pause/Resume/Skip/Retry behavior where applicable. Discussed open decisions around workflow definition formats, upgrades, event delivery, consistency and simulation/testing.

**Critical nuance:** The assistant's recap still treated automations/workflows as a prominent subsystem. The user then introduced a more fundamental principle: **all meaningful application behavior must be operation-based**, including ordinary reads and UI button clicks. The next section supersedes the narrower framing.

## 8. Universal operation model: EVERYTHING is configurable behavior

**USER (verbatim):**

> Ok not bad. Tho one thing that we need to bake in from day 1 is to make EVERYTHING action/workflow/automation/... (w/e term fits best, maybe even a other) based. Like fetching the thread list should be an outcome/output of a (default) configured action/workflow/automation. If we do this, then it makes it super easy to configure the WHEN or the IF or the ACTION(s) itself (and therefore the output). Does that make sense ? Do you see the potential and use cases? Like thisakes it even more configurable than "just" plugins, it makes plugins (native or custom) fine grained cause u could override the default behavior or just add additional behavior on top of the default. Like if I click on the new thread button rather than call a simple newThread fn we could call the configured action (or use appropriate term) that would maybe have a custom IF or a custom sequence of actions (callbacks?).

**ASSISTANT (reconstructed):** Identified this as the central architectural principle. Suggested names: **Operation** = universal typed, discoverable, configurable unit of meaningful application behavior; **Workflow** = composition of operations; **Automation** = trigger/condition binding that invokes operations/workflows. The naming is a proposal, not final. Every meaningful behavior (including `threads.list`, `threads.create`, `messages.send`, `models.invoke`, `tools.execute`, `tests.run`, `plugins.install`, etc.) is invoked through a configurable operation contract, regardless of caller (UI, CLI, API, agent, event, schedule, peer). Plugins supply default implementations, fine-grained decorators, guards, transformations, fallbacks and replacements; callers remain unchanged. This supports cross-cutting customization without forking plugins.

Examples discussed:

- `threads.list`: default query, optionally federated results, enrichment, filtering, caching, ranking, agent status, project-specific behavior.
- `threads.create`: UI button invokes configured behavior; could validate permissions, select agent/model, create JJ workspace, create thread, initialize memory, send message, reserve compute and notify others.
- `models.invoke`: quota checks, model routing, team account pools, fallback chains.
- `tests.run`: local or distributed sharding and caching.
- `tools.execute`: sandbox, approvals, auditing and remote placement.
- `plugins.install`: scanning, authorization, testing and activation.

Suggested operation composition mechanisms: replace, before, after, around, guard, fallback, parallel, branch, retry, cache, observe, trigger. Operation configuration can vary by system/installation/organization/project/user/thread scope, with deterministic precedence and protection of enforced invariants. Workflows are operations that invoke other operations. Automations are WHEN/IF bindings to operations. One behavior can be invoked from UI, CLI, agent, API, event or peer.

**Performance and correctness constraints:** Universal operations do **not** imply heavyweight durable workflow persistence, serialization, RPC or event sourcing for every tiny call. Keep local direct operations close to normal Effect service calls; resolve/cache compositions; opt into durable/distributed/reactive execution as appropriate. Not every private helper function needs a registry entry—every externally meaningful behavior does. Enforce composition order, typed outputs, authorization boundaries, transactional/compensating semantics and safe after-commit side effects.

**STATUS:** `MUST` universal operation model; `MUST` defaults replaceable and augmentable; `MUST` UI reads and mutations participate; `MUST` fine-grained customization; `PREFERRED` terms Operation / Workflow / Automation; `MUST` no needless overhead on hot paths; `OPEN` exact API and composition semantics.

---

# Part IV — Materializing the decisions (November 23)

## 9. Request for a Claude Opus handoff

**USER (verbatim):**

> ok whats the best way for us to materialize all of the agreed decisions; without too much implem details, into somt that claude opus can use?

**ASSISTANT (reconstructed):** Recommended a single canonical, versioned `VISION.md` Product & Architecture Charter, rather than an implementation plan or fixed directory structure. Structure: vision/scope; non-negotiable principles; product capabilities; architecture decision register; concrete end-to-end acceptance scenarios; constraints/non-goals; open questions. Keep `MUST`, `DECIDED`, `PREFERRED`, `CANDIDATE`, `OPEN`, `REJECTED` separate. Requirements should be observable and include rationale. Opus should audit existing dshfiles, identify reusable code, challenge contradictions and proposed technology, and produce a component/contract-level architecture, tradeoff analysis, outstanding decisions and validation plan **before coding**. Do not silently weaken hard requirements or overengineer speculative features.

**USER (verbatim):**

> ok go

**ASSISTANT (reconstructed):** Created `VISION.md` (~3,900 words), consolidating the charter, requirements, capability inventory, decisions, acceptance scenarios, open questions and handoff instructions. The file is available alongside this source document.

**USER (verbatim):**

> ok i need our current conversation as a SOURCE.md file as well.w

**ASSISTANT action:** Prepared this provenance-oriented reconstruction, with verbatim user messages where available and explicitly labeled assistant summaries.

---

# Part V — Cross-cutting decision provenance and interpretation

## A. Strongest user-authored non-negotiables

1. **Everything is pluggable and replaceable.** This includes durability, multiplayer, VCS isolation, frontend, CLI, execution and security policy, not merely optional integrations.
2. **Everything meaningful is operation-based.** Reads, writes, buttons and background tasks invoke configurable defaults that can be extended, intercepted or replaced.
3. **Durability and distribution are hard requirements**, but not mandatory heavyweight infrastructure for the smallest installation.
4. **No architecture chosen merely for initial convenience if it creates avoidable long-term debt.** Invest more effort upfront where a real-world need makes the better solution clear; avoid ceremonial abstractions.
5. **Independent installations must collaborate and share individual resources.** No required global authority. Humans, agents, bots, services and automations are participants.
6. **Fast and simple local operation** comparable to lightweight coding-agent CLIs, with no mandatory PostgreSQL, Redis, VPN, cluster or external service.
7. **Transparent, performance-aware distributed work**: remote/sharded tests and builds when actually advantageous, otherwise local.
8. **Resource sharing**: compute and model capacity, grants, quotas, semaphores/leases, team pools and potentially reciprocal community exchange.
9. **First-class automations**: WHEN X, IF Y, THEN Z, including long-running, distributed, durable workflows.
10. **Preserve the best of dshfiles** (CLI, OptMem, JJ isolation, run control, communications, backlog, analytics, model/provider features) and offer best-effort DSH compatibility plus a migration skill.
11. **Effect-native TypeScript first**; possible WASM and Lua plugin support; Promise convenience only secondary if worthwhile.
12. **Alchemy for deployment**; keep cloud/vendor-specific semantics behind pluggable adapters.
13. **No premature folder structure**; use plugin-first organization, DDD/hexagonal only where justified.
14. **Offline collaborative merging is not a current priority**, though architecture should not make it impossible.

## B. Proposed technologies are not requirements

| Technology / concept | What it might provide | Status / caution |
|---|---|---|
| Effect | Native typed effects, dependency injection, lifecycle, errors, concurrency | Accepted primary TS direction |
| Effect Cluster | Intra-installation distributed entities/coordination | Optional candidate plugin |
| Effect Workflow | Durable orchestration | Optional candidate plugin |
| Foldkit | Frontend composition, shared Effect ecosystem | Strong preference / accepted direction |
| Alchemy | Infrastructure deployment across environments | User-selected deployment tooling |
| Iroh | Native P2P connectivity, relay/discovery | Candidate, assess Cloudflare/browser compatibility |
| ATProto | Portable identities, discovery/federation inspiration | Inspiration/candidate, not mandated as the complete protocol |
| UCAN | Delegated capabilities | Candidate, evaluate revocation and enforcement |
| BitTorrent | Content addressing, swarm contribution, reciprocity ideas | Inspiration, not a mandate to copy its protocol |
| REAPI / Bazel | Remote execution, caching, test/build distribution | Candidate, especially for hermetic jobs |
| SQLite | Embedded local persistence | Strong default candidate, not hard dependency |
| Postgres | Server-scale storage | Optional adapter |
| Cloudflare Durable Objects | Hosted durable coordination/state | Optional deployment/runtime profile |
| JJ | Workspace isolation and integration coordination | Existing dshfiles behavior to preserve/adapt |
| Tailscale / Headscale / NetBird / Nebula | Optional connectivity overlays | Candidates; networking != authorization/sandboxing |
| WASM / WIT | Cross-language portable plugin ABI | Desired support, ABI details unresolved |
| Lua | Lightweight user scripts and hooks | Desired support, interpreter/sandbox unresolved |
| Credits / staking-like exchange | Optional reciprocal resource economy | Plugin-side project, not a foundational financial protocol |

## C. Explicitly avoided approaches

- Hardcoded application services that bypass the operation/plugin model.
- A global centralized installation authority as the *required* topology.
- Mandatory PostgreSQL/Redis/Effect Cluster/Cloudflare for local startup.
- Making every function invocation a network call or durable workflow transaction.
- Treating every state type as a CRDT, or requiring global consensus for all operations.
- Pretending arbitrary external side effects have exactly-once semantics without idempotency/coordination.
- Exposing raw credentials to consumers of shared model capacity.
- Assuming consumer subscriptions can legally be pooled or resold without checking provider terms.
- Rebuilding all existing working dshfiles code simply for architectural purity.
- Locking in directory layout or applying DDD/hexagonal patterns without demonstrable need.
- Turning speculative economic/federation features into mandatory dependencies of a minimal local harness.

## D. Open design questions worth presenting to Opus

1. Minimal operation/plugin kernel: what is truly irreducible bootstrap versus replaceable behavior?
2. Exact operation contract and composition semantics: ordering, scoped resolution, interception, streams, errors, versioning, performance.
3. Stable identity, discovery, authority transfer and trust across federated installations.
4. How to coordinate mutable resource state without a mandatory global leader, including fencing and partitions.
5. Which portable protocol spans Effect-native, WASM, Lua, HTTP and P2P plugins.
6. How plugin HMR interacts with durable in-flight runs, migration and remote nodes.
7. How to express resource capacity, reservations, leases, quotas and measured usage across heterogeneous providers.
8. How to represent model capacity when subscriptions have opaque or nontransferable limits.
9. How to snapshot and synchronize uncommitted JJ/Git workspace state for remote execution.
10. When distributed test/build execution actually beats local execution; caching and sharding design.
11. How to define workflow durability, retries, compensation and safe external effects across adapters.
12. What security properties must be enforced below pluggable policy (sandbox boundaries, capability validation, secrets).
13. How to preserve/migrate dshfiles semantics and DSH plugin compatibility without constraining the kernel.
14. How to validate performance, simplicity, federation and failure recovery with concrete executable scenarios.
15. Which resource-economy concepts are optional extensions versus useful neutral accounting primitives.

## E. Representative end-to-end scenarios

1. Launch a tiny local CLI with no server, network, database service or cluster; invoke default operations quickly.
2. Override `threads.list` with federated search and enrichment without editing the UI or default plugin.
3. Extend `threads.create` to allocate a JJ workspace, select agent/model and initialize memory, without changing the New Thread button.
4. Share a thread, agent or worker with another independent installation without changing its stable resource identity.
5. Run development on machine A and tests on machines B/C using exact workspace snapshots; choose local execution when faster.
6. Let a team member contribute idle compute to a shared pool with explicit quotas, authorization and revocation.
7. Share authorized model API capacity through a gateway with budgets and concurrency policies, never leaking credentials.
8. Receive a GitHub issue event, check policy/budget, allocate shared resources, run an agent, distribute tests, wait for review and survive restarts.
9. Allow an external agent or MCP-connected service to participate as a properly authorized principal.
10. Hot-replace a plugin while preserving active runs and guaranteeing predictable composition semantics.
11. Move resource hosting from a local machine to a VPS/Cloudflare while preserving identity and permissions.
12. Optionally reward contributions to a task through resource credits without requiring that economy for ordinary operation.

---

# Instructions for an architecture agent

Use `VISION.md` as the normative charter and this `SOURCE.md` as rationale/provenance. Preserve the user's strongest requirements, particularly **universal operations** and **universal pluggability**. Do not convert candidates into mandates. Audit `astahmer/dshfiles` to determine actual current features, architecture and reusable implementations rather than relying solely on conversational summaries. Surface contradictions explicitly. Prefer concrete acceptance tests and contract boundaries over package trees or speculative abstractions. Optimize for a correct long-term architecture **and** fast, minimal local behavior. Ask for clarification where choices materially change the architecture; do not silently infer agreement from an assistant proposal.
