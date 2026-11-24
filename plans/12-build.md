# Build plan: from PoCs to the real harness

Goal (user, 2026-11-24): validate every PoC, fix what is left, combine them so they benefit from each other, then build the real thing. "The real thing" is the first milestone of [03-harness.md](03-harness.md#first-milestone-decided-2026-11-23): a local daily driver that replaces dshfiles, on the operation kernel, with the federation, remote and deployment spikes. Later milestones (resource pools, economy, security hardening) stay in their plans.

## Resume here

Phases 1–3 done. Phase 4: acceptance suite in `acceptance/` (one test per criterion); remaining work is listed in acceptance/README.md. Read the progress table, then the phase section. Each step lands as its own jj revision with tests; `pnpm run check` must stay green and fast (`test:unit` < 3 s, whole suite < 10 s).

## Progress

| Phase | Step                                                                                                                                                | Status      | Revision |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- |
| 0     | All PoCs green, open issues listed                                                                                                                  | done        | —        |
| 1     | `packages/transport`: shared WS/HTTP server + typed client, exposure allowlist, subscriptions with snapshot/delta and resume tokens                 | done        |          |
| 1     | `packages/plugin-host`: hot plugins, version history, probation, revert (from poc/hmr)                                                              | done        |          |
| 1     | `plugins/storage-sqlite`: SqlClient layers for Node, Bun and Durable Objects; migrations per plugin                                                 | done        |          |
| 1     | `plugins/threads`: threads + messages operations, live subscriptions, provenance, participants                                                      | done        |          |
| 1     | `plugins/runs`: durable run journal, XState run machine, pins, approvals, cancel (from poc/durability)                                              | done        |          |
| 1     | `plugins/observability`: tracing, usage attribution (from poc/observability)                                                                        | done        |          |
| 1     | `packages/runtime`: entry point, profiles (local, server, worker), config, secrets references, platform layers                                      | done        |          |
| 2     | `plugins/models`: effect/ai providers (Anthropic, OpenAI, OpenAI-compatible for DeepSeek), accounts, fallback chains, a scripted provider for tests | done        |          |
| 2     | `plugins/tools-core`: bash, read, write, edit/apply-patch, grep, glob, all as operations with approval guards                                       | done        |          |
| 2     | `plugins/agent-loop`: native turn loop on `agent.run`, streaming, steering, queue, interruption, context compaction                                 | done        |          |
| 2     | `plugins/workspace-jj`: per-thread JJ workspaces, integration, snapshots                                                                            | done        |          |
| 2     | `plugins/instructions`: AGENTS.md/CLAUDE.md discovery (`instructions.resolve`)                                                                      | done        |          |
| 2     | `plugins/memory`: OptMem port                                                                                                                       | done        |          |
| 2     | `plugins/agent-runtimes`: Claude Code and Codex behind `agent.run`                                                                                  | done        |          |
| 2     | `apps/cli`: `mao` CLI (threads, run, ops, plugins, worker join), bundled + bun binary                                                               | done |          |
| 2     | `apps/web`: Foldkit UI plugin (threads, chat, run control, plugin history) over the transport                                                       | done |          |
| 3     | `plugins/federation`: identities, capabilities, remote resources (from poc/federation)                                                              | done |          |
| 3     | `plugins/fleet`: workers, placement planner, snapshot sync, `tests.run` (from poc/distributed)                                                      | done |          |
| 3     | `deploy/`: Alchemy stacks for Cloudflare and VPS (from poc/deploy-cloudflare)                                                                       | done |          |
| 4     | Milestone acceptance 1–11 demonstrated end to end; docs; PoCs retired into packages                                                                 | todo        |          |

## Rules for this build

1. Port what the PoCs proved; do not redesign them without a measured reason. A PoC folder is deleted once its package covers every claim it tested.
2. Plugins live in `plugins/<name>` and depend on contracts (operation definitions), never on another plugin's internals. A contract other plugins import lives in a small `contracts` module of the owning plugin.
3. Tests: unit tests in-process; one system test per cross-process claim. Model calls in tests use the scripted provider; real providers are exercised by an opt-in smoke command, never by `pnpm test`.
4. Credentials are `secret:ALIAS` references resolved from the environment at the entry point.
5. Every user-facing capability is an operation, reachable from CLI, web and agents.
