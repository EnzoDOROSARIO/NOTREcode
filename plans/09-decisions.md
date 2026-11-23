# Decision register

## Current decisions

| Topic                     | Status                         | Direction                                                                                                                                                                                        | Source                                 |
| ------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Product                   | `DECIDED`                      | Best agent harness first, on a reusable plugin/operation runtime; no speculative platform detours                                                                                                | assistant T:2214, ratified 2026-11-23  |
| Universal operations      | `MUST`                         | Any business-logic function is an overridable/extendable operation, from day 1                                                                                                                   | user T:3953, 2026-11-23                |
| Operation vocabulary      | `DECIDED` (naming revisitable) | Operation / Workflow / Automation                                                                                                                                                                | assistant T:3963, ratified 2026-11-23  |
| Operation kinds           | `DECIDED`                      | query / mutation / stream / subscription                                                                                                                                                         | 2026-11-23                             |
| Composition               | `PREFERRED`                    | Fixed phases, named bands + before/after, Nix-style replace strength, tie = error, explain                                                                                                       | research 2026-11-23                    |
| Scope order               | `DECIDED`                      | `thread > project > user > org > installation`; agents are participants matched by selector, not scopes                                                                                          | 2026-11-23                             |
| Vocabulary for actors     | `DECIDED`                      | "Participant" (security literature says "principal")                                                                                                                                             | user 2026-11-23                        |
| External hooks            | `DECIDED`                      | Claude/Codex-style shell/HTTP/MCP hooks through an adapter plugin that emits typed contributions                                                                                                 | 2026-11-23                             |
| Name and license          | `DECIDED`                      | `maocode`, MIT                                                                                                                                                                                   | user 2026-11-23                        |
| Toolchain                 | `DECIDED`                      | pnpm 12, latest TypeScript / Effect / Alchemy pinned exactly (no `^`), oxlint + oxfmt as in dshfiles, tsrs for type checking, turbo only if needed                                               | user 2026-11-23                        |
| Run pinning               | `DECIDED`                      | Durable runs pin behavior; guards re-evaluated live                                                                                                                                              | 2026-11-23                             |
| Pluggability              | `MUST`                         | Everything is a plugin; first/third-party parity                                                                                                                                                 | user T:2044                            |
| Core language             | `DECIDED`                      | TypeScript + Effect 4, Effect exposed directly                                                                                                                                                   | user T:2479                            |
| Contracts                 | `DECIDED`                      | Effect Schema, serializable, versioned                                                                                                                                                           | 2026-11-23                             |
| Promise API               | `OPEN`                         | Optional fallback                                                                                                                                                                                | user T:2479                            |
| WASM / Lua                | `PREFERRED`                    | Desired plugin paths; evaluate WIT / Extism                                                                                                                                                      | user T:2054                            |
| Native code               | `PREFERRED`                    | Go/Rust only for measured bottlenecks; Node first, Bun benchmarked                                                                                                                               | assistant T:1981, T:2002               |
| Federation                | `MUST` / `DECIDED`             | No central authority (`MUST`); federated, P2P-capable, resource-scoped authority (`DECIDED`)                                                                                                     | user T:2473, assistant T:2485 ratified |
| Identity                  | `CANDIDATE`                    | Self-certifying keys; pluggable DID methods; no `did:plc` dependency                                                                                                                             | 2026-11-23                             |
| Transport                 | `CANDIDATE`                    | Iroh native; HTTPS/WS/WebTransport for browsers and serverless; optional overlays                                                                                                                | assistant T:2613                       |
| Authorization             | `CANDIDATE`, deferred          | UCAN-style capabilities                                                                                                                                                                          | assistant T:2634                       |
| Security                  | `DEFERRED`                     | Keep the floor in [08-security.md](08-security.md)                                                                                                                                               | user 2026-11-23                        |
| Resource sharing          | `PREFERRED` plugins            | Wanted; core must not preclude                                                                                                                                                                   | user 2026-11-23                        |
| Economy                   | `PREFERRED` plugin             | Never core; no blockchain                                                                                                                                                                        | user T:2918                            |
| Frontend                  | `DECIDED`                      | Foldkit, as a plugin; selective DSH vendoring                                                                                                                                                    | user T:1, T:2046                       |
| Frontend packages         | `DECIDED`                      | Foldkit Plus `foldkit-bundle`, `foldkit-surface`, `foldkit-mixins` / `foldkit-mixins-ui` on Foldkit 0.171 with a pnpm peer override; agent packages deferred, remote/sync rejected (poc/web-hmr) | user 2026-11-23                        |
| State machines            | `DECIDED`                      | XState v6 (beta accepted) for explicit lifecycles and actors, server and client; Effect owns effects and resources                                                                               | user 2026-11-23                        |
| Hot reload                | `MUST`                         | Smooth, state-preserving HMR for both frontend and server plugin code                                                                                                                            | user 2026-11-23                        |
| Plugin versions           | `MUST`                         | Automatic content-addressed plugin history, auto-revert on defects during probation, explicit revert to any earlier version                                                                      | user 2026-11-23                        |
| Platform access           | `DECIDED`                      | No `node:*` imports; Effect platform services with layers provided at the entry point; enforced by oxlint                                                                                        | user 2026-11-23                        |
| CLI packaging             | `CANDIDATE`                    | Node + bundle + compile cache, Bun compile, scriptc, Porffor, Perry: pick by measured startup (startup PoC)                                                                                      | user 2026-11-23                        |
| Desktop                   | `PREFERRED`                    | PWA first, optional WebView, no Electron                                                                                                                                                         | assistant T:1147                       |
| Deployment                | `DECIDED`                      | Alchemy, with shipped examples for Cloudflare, VPS, AWS                                                                                                                                          | user T:2048, 2026-11-23                |
| Agent runtimes            | `DECIDED`                      | `agent.run` is a first-class contract with several implementations: native loop and external agent CLIs (Claude Code, Codex, OpenCode, pi); in the first milestone                               | user 2026-11-23                        |
| AWS deployment            | `DEFERRED`                     | Cloudflare and VPS Alchemy stacks first; AWS later                                                                                                                                               | user 2026-11-23                        |
| Local storage             | `PREFERRED`                    | Files / SQLite; no Postgres or Redis                                                                                                                                                             | user T:1681                            |
| Hosted storage            | `OPEN`                         | DO storage, Postgres, others by advertised capability                                                                                                                                            | —                                      |
| Durability backend        | `CANDIDATE`                    | Local journal, Effect Workflow (`effect/workflow`, stable in 4.1), Durable Objects                                                                                                               | —                                      |
| Distributed entities      | `CANDIDATE`                    | Effect Cluster inside one installation, never the federation substrate                                                                                                                           | assistant T:2735                       |
| Distributed builds/tests  | `CANDIDATE`                    | REAPI for hermetic jobs; Nix, sccache                                                                                                                                                            | assistant T:3048                       |
| VCS                       | `PREFERRED`                    | Reuse the JJ coordinator; Git and JJ plugins                                                                                                                                                     | user T:1681                            |
| Compatibility             | `DECIDED`                      | Best-effort DSH/Cordis + conformance tests + migration skill                                                                                                                                     | user T:2056                            |
| Performance budgets       | `DECIDED` (targets)            | [03-harness.md](03-harness.md#performance-budgets)                                                                                                                                               | assistant T:1806, ratified 2026-11-23  |
| First milestone           | `DECIDED`                      | Local daily driver + federation and remote spikes                                                                                                                                                | 2026-11-23                             |
| Folder organization       | `OPEN`                         | Agent decides after audit; plugin-first; no `interfaces/` silo                                                                                                                                   | user T:2475                            |
| Offline multiplayer merge | `DEFERRED`                     | Keep possible                                                                                                                                                                                    | user T:2052                            |

## Rejected

1. A single global authority, mandatory central cluster or mandatory federation server.
2. Mandatory Postgres, Redis, Effect Cluster, always-on server, VPN or cloud for the local CLI.
3. Every local operation paying for durable, RPC or distributed orchestration.
4. Every resource as a CRDT, global event sourcing, distributed shared memory.
5. Distributing tiny tasks when that makes them slower.
6. Strict legacy compatibility at the expense of the architecture.
7. A mandatory blockchain, token, marketplace or economy.
8. Gratuitous DDD/hexagonal layers, arbitrary folder taxonomies, reinventing Effect primitives.
9. Assuming exactly-once external side effects.
10. Silent last-wins composition, load-order-dependent hooks, free integer priorities.
11. Building our own distributed consensus; Kubernetes as a requirement.

## Superseded

| Earlier position                                                              | Replaced by                                         | Where                            |
| ----------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------- |
| Postgres authoritative + S3                                                   | Embedded local storage, no hard Postgres            | T:1148 → user T:1681             |
| One centralized logical authority per installation                            | Federated, resource-scoped authority                | T:2159 → user T:2473             |
| "Federation eventually, don't implement yet"                                  | Sharing across installations is part of multiplayer | T:2449 → user T:2477             |
| Automations as a separate subsystem                                           | Universal operations                                | T:3607 → user T:3953             |
| Operations limited to "externally meaningful" behavior                        | Any business-logic function                         | VISION draft → user 2026-11-23   |
| Alchemy `PREFERRED`, WASM/Lua and security `DECIDED`, resource sharing `MUST` | Statuses corrected                                  | VISION draft → review 2026-11-23 |

## Open questions

1. Smallest viable kernel; what is truly bootstrap-critical.
2. Operation composition details ([01-operations.md](01-operations.md#open-questions)).
3. Identity addressing, key rotation and recovery without a directory.
4. Authority transfer, leases, fencing and partitions without a global cluster.
5. Transport and discovery mix across native peers, browsers, serverless and restricted networks.
6. Which parts of Effect Workflow/Cluster to reuse, and where they conflict with portability.
7. Storage capability contracts and the guarantees each backend provides.
8. Cross-language ABI for WASM and Lua.
9. Execution planner: cost/latency estimates, syncing uncommitted work, validating results.
10. Model capacity sharing under provider terms and opaque quotas.
11. Agents safely generating, testing and activating plugins and compositions.
12. dshfiles reuse audit: reuse, adapt, redesign or drop.
13. Reference hardware for the performance budgets.
14. Which capabilities need first-class contracts now versus later plugins. Decided so far: `agent.run` (several runtimes), `instructions.resolve`, `checkpoints.*`.
