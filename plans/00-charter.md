# Charter

The charter says what we build; [PRINCIPLES.md](../PRINCIPLES.md) says how we must think while building it.

## North star

**The same configurable, plugin-defined operation system powers a tiny local coding-agent CLI and a federated network where humans and agents collaborate, automate work, and share compute and model capacity — without changing the underlying application model.**

Layering (assistant formulation, T:4355):

1. Plugins define which capabilities exist.
2. Operations define what the application does.
3. Workflows define how operations compose.
4. Automations define when they execute.

## Vision

A **universally pluggable, operation-driven, durable, federated, multiplayer platform for human and agent work**, whose first product composition is the best coding/multi-agent harness we can build. A minimal installation feels as fast and simple as Pi (T:1681); richer installations collaborate across organizations, coordinate remote execution across a fleet ("my other Mac, a VPS, a Pi, boat.dev microVMs", T:1113), share compute and model capacity, and automate arbitrary behavior.

The platform is **not** a monolithic agent app with a plugin API bolted on. Its own features are compositions of the same public primitives external developers use.

Guiding rule from the user (T:2473): _"any decision that is easy now but becomes debt later is wrong. We should always strive to pick the best solution even if it needs more effort upfront, as long as it matches real world use case."_ Equally: no ceremonial abstractions (T:2475 "no bullshit and over engineering allowed").

## Intended users and scenarios

1. Individual developer: fast local CLI, durable threads, tools, memory, workspace isolation. The user is the first user; the harness must be a daily driver before anything else.
2. Team: humans and multiple agents across threads, projects and machines, multiplayer from day 1 (T:1113).
3. Independent installations sharing selected agents, threads, tasks, workers and services without surrendering ownership (T:2477).
4. An agent distributing expensive tests/builds to remote machines when that is actually faster (T:2914).
5. Community contribution of compute, model capacity, agent work or review — via plugins (T:2918, T:2924).
6. Operators customizing any default behavior through plugins, compositions and automations instead of forks.

## Invariants

| Id  | Invariant                                                                                                                                                                                                                                                                          | Status                                              | Detail                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| P01 | **Universal operations, from day 1.** Any function that could be seen as business logic is an overridable, extendable, typed operation — reads, writes, UI actions, agent actions, routing, file ops, plugin installation.                                                         | `MUST`                                              | [01-operations.md](01-operations.md)                                                             |
| P02 | **Universal pluggability.** Every application capability is a replaceable plugin, first- and third-party on the same public API.                                                                                                                                                   | `MUST`                                              | [02-kernel-plugins.md](02-kernel-plugins.md)                                                     |
| P03 | **No mandatory central authority; independent installations share individual resources** (agents, threads, workers).                                                                                                                                                               | `MUST`                                              | [04-federation-multiplayer.md](04-federation-multiplayer.md)                                     |
| P04 | **Durable, correct execution** across crash, restart, disconnect, worker loss; idempotency/fencing/leases instead of promised exactly-once.                                                                                                                                        | `MUST`                                              | [05-execution-durability.md](05-execution-durability.md)                                         |
| P05 | **Multiplayer from day 1** with general participants: humans, local/remote agents, bots, webhooks, MCP callers, automations.                                                                                                                                                       | `MUST`                                              | [04-federation-multiplayer.md](04-federation-multiplayer.md)                                     |
| P06 | **Distributed, performance-aware execution.** Remote workers (known or provisioned) are required; splitting one run across machines (edit on A, tests on B/C) is used only when it is faster or otherwise better — "if that's not better perf wise then forget about it" (T:2914). | `MUST` remote execution; conditional for split runs | [05-execution-durability.md](05-execution-durability.md)                                         |
| P07 | **Resource sharing** (compute pools, model capacity pools, reciprocity). Wanted, delivered as plugins; core contracts must not preclude them.                                                                                                                                      | `PREFERRED` (plugins)                               | [06-resources.md](06-resources.md)                                                               |
| P08 | **Security and isolation.** Deprioritized for now in favor of harness quality; keep the cheap floor that makes it addable later.                                                                                                                                                   | `DEFERRED`                                          | [08-security.md](08-security.md)                                                                 |
| P09 | **Dynamic lifecycle.** Install/enable/update/replace plugins while running, make-before-break, no silent behavior change for in-flight runs.                                                                                                                                       | `MUST`                                              | [02-kernel-plugins.md](02-kernel-plugins.md)                                                     |
| P10 | **Portability and operational simplicity.** One-command start, zero external services locally, very quick boot; also deployable to VPS, AWS and Cloudflare Durable Objects (via Alchemy).                                                                                          | `MUST`                                              | [07-deployment-storage.md](07-deployment-storage.md)                                             |
| P11 | **Open interoperability.** Effect-native TypeScript first; serializable, versioned contracts across process/machine/language; best-effort DSH compatibility plus a migration skill.                                                                                                | `MUST`                                              | [02-kernel-plugins.md](02-kernel-plugins.md)                                                     |
| P12 | **Observability and verifiability.** Traces, structured events, cost attribution, run inspection, "explain why this ran", conformance suites, benchmarks.                                                                                                                          | `MUST`                                              | [01-operations.md](01-operations.md), [10-acceptance-validation.md](10-acceptance-validation.md) |

Derived requirements the user considers implied by durable + distributed (T:2048) and therefore not listed separately: versioned protocols for rolling upgrades, reproducible execution records (plugin versions, prompts, models, tool definitions, workspace revisions), plugin lockfile, backpressure, graceful degradation when an optional plugin fails, headless parity (everything reachable from CLI/SDK), backup/export/import, local-to-cloud migration.

## Non-goals

1. Not a general-purpose distributed runtime shipped before a working agent harness ("months of platform before running a single agent", T:1971).
2. Not a hosting service or marketplace; any economy is an optional plugin.
3. Not a 100 % Cordis/DSH clone (T:1111: "doesn't matter if ours isn't 100% equivalent").
4. Not offline multiplayer merging for now (`DEFERRED`, T:2052).
5. No mandatory desktop app or Electron (PWA first, optional system WebView; assistant proposal T:1147, `PREFERRED`).
6. Not a security product in the first iterations (see P08).

## Instructions for the architecture agent

Treat these plans as authoritative for goals and status-tagged decisions, not as a mandate to adopt every candidate. Audit `~/dev/dshfiles` and the DSH checkout before proposing concrete reuse. Challenge inconsistencies and mistaken technical assumptions; never present a hypothesis as verified. First deliverables, without implementation:

1. Requirements matrix: every `MUST` and acceptance scenario → contracts/components, with gaps.
2. Contract-level architecture: kernel, operations, plugin lifecycle, federation boundaries, durability, execution.
3. Tradeoff analysis for the high-risk decisions in [09-decisions.md](09-decisions.md).
4. dshfiles reuse audit.
5. Decision requests with recommended defaults.
6. Validation spikes from [10-acceptance-validation.md](10-acceptance-validation.md).
