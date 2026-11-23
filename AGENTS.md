# maocode

Plugin-first coding and multi-agent harness. Every piece of business logic is an operation that plugins replace, guard, decorate or observe. Read [README.md](README.md) and [plans/README.md](plans/README.md) before architectural work; the plans hold the status-tagged decisions. The global contract (`~/.dsh/AGENTS.md`) holds harness-neutral defaults; this file holds maocode rules.

## Baseline rules

These apply even without the global contract.

1. Use `jj`, not `git`. One logical change per revision: Conventional Commit title, body says why, no `Co-Authored-By` or agent handles. Always pass `-m` to `jj describe` and `jj squash`: a bare command opens an editor and hangs.
2. Before a history edit, run `jj status` in each affected workspace. Never rewrite a revision another workspace holds as `@` or builds on. After a rebase, check `jj log -r 'conflicts()'`.
3. Read a file before you overwrite it. Fix the cause with the smallest edit.
4. Done means a fresh, focused check passed. A regression check fails before the fix and passes after. Report `Verified: <command> → <result>` and `Unverified: <what>`.
5. Never `sleep` or loop a tool to pass time. Wait on a notification, or end the turn with a named wake.
6. Never print secrets. Refer to them by env var name or `secret:ALIAS`.
7. Never push or publish without authorization.

## Architecture rules

1. **Business logic is an operation.** Any function that could be seen as business logic is defined with `defineOperation` and called through the kernel (`Kernel.invoke` / `Kernel.stream`), never imported directly by callers. UI, CLI, agents, automations and peers call the same operation.
2. **Extend through contributions, never forks.** Change behavior with `contribute(op).admit | prepare | around | impl | finalize | observe`. dshfiles ended up vendoring 28 native plugins because seams were missing; if a seam is missing here, add an operation or a phase hook, not a copy.
3. **Order is declared.** Use bands and `before`/`after`. Never rely on plugin load order. Two `impl` in the same slot is an error: resolve it with `overrides`, a scope or a strength, not by reordering.
4. **The kernel does not know what an agent is.** Agents, threads, memory, VCS, storage and UI are plugins. A change that teaches the kernel a domain concept needs a plan update first.
5. **Contracts are Effect Schema** so they serialize across processes, machines and languages. Validate external data once at the boundary; internal code takes the decoded types.
6. **Hot reload is make-before-break and reversible.** Build and validate the next generation, swap, drain the old one. Never tear down a plugin before its replacement is live. Every loaded plugin version is recorded by content hash; a version that throws defects during probation is reverted automatically, and `plugins.revert` restores any earlier version, also after a restart. Durable runs pin their plan; guards always come from the current generation.
7. **The fast path stays fast.** An operation nobody extends compiles to its implementation. Do not add mandatory persistence, RPC or spans to every call; make them contributions or opt-in.
8. **State machines and actors use XState v6** (beta is accepted), on the server and in the client. Effect owns effects, resources and concurrency; XState owns explicit lifecycles.
9. **The web UI is Foldkit**, as a plugin. Reuse Foldkit and Foldkit Plus packages before writing framework code.

## Adopt, port or build

Choose one and say why:

1. **Adopt** an existing library or Effect primitive when it covers the need. Do not reinvent Effect (`Layer`, `Scope`, `Stream`, `Schedule`, `ExecutionPlan`, `effect/workflow`, `effect/rpc`).
2. **Port** when an existing project does the hard part: `~/dev/dshfiles` (the user's DSH plugins), the DSH/Cordis checkout, `~/.references/opencode`, `~/.references/t3code`, `~/.references/codex`. Keep license and provenance; reimplement against maocode contracts.
3. **Build** when a port carries more debt than the feature is worth.

Verify against the installed version, not a README: read `node_modules/<pkg>` types and the matching reference checkout (`~/.references/effect-4.1.0` for Effect).

## Writing plugins

1. Make every significant or opinionated feature configurable or independently switchable, with sensible defaults. A feature that spends tokens, money or machine time on its own ships off by default until a measurement shows it pays for itself.
2. **A capability the user has, the agent gets.** Because every behavior is an operation, agents discover it through the registry. Reads are queries. Write operations say in their description that they run only when the user asked. A destructive operation takes an explicit opt-in field with no default. Each new user-visible state transition has a way to see the result and, where meaningful, reverse it.
3. Work that fetches, opens a socket, spawns a process or runs a long job leaves one span per unit (`<subject> <verb>`, identities and counts only, no payloads).
4. Every user-facing warning or error gives a recovery path: what to change or do next. Never a dead-end message.
5. Every UI works on a phone: 390 px width, 44 px touch targets, keyboard-only use.
6. Credentials are stored as references (`secret:ALIAS`), resolved server-side, never sent to a client or a remote worker by default.

## Effect

1. Effect 4.1, pinned. Module paths: `effect`, `effect/workflow`, `effect/rpc`, `effect/http`, `effect/sql`, … No `effect/unstable/*`.
2. `Effect.gen` / `Effect.fn`, `Schema.TaggedError` for domain errors, `Context.Service` + `Layer` for services, `Scope` for lifetimes.
3. Wrapping an unchanged Promise implementation in `Effect.tryPromise` is not a migration.
4. Patterns: `~/.references/opencode/packages/core/src`, `~/.references/t3code/apps/server/src`.
5. **No `node:*` imports.** Use Effect platform services: `FileSystem`, `Path`, `effect/process` (`ChildProcess`), `effect/http` (`HttpServer`, `HttpClient`), `effect/socket`, `effect/crypto`, `effect/sql` with `@effect/sql-sqlite-node` / `@effect/sql-sqlite-do`. Provide platform layers (`NodeServices.layer`, `NodeHttpServer`, …) once at the entry point, so the same code runs on Node, Bun, workerd and the browser. oxlint enforces this (`no-restricted-imports`); benchmarks and build scripts are exempt. A genuine gap gets one `oxlint-disable-next-line` with the reason at a single adapter.

## Toolchain

1. Node comes from fnm, pinned by `.node-version` (Node 24 runs `.ts` directly: erasable syntax only, relative imports end in `.ts`).
2. pnpm 12: exact versions everywhere (`saveExact`); a version two manifests share goes in the `catalog:` of `pnpm-workspace.yaml`. pnpm 12 has no `-s`: use `pnpm run <script>`.
3. Checks: `pnpm run typecheck` (tsrs), `pnpm run lint` (oxlint + antislop), `pnpm run fmt` / `fmt:check` (oxfmt), `pnpm exec vitest run <path>`. Focused checks first; run the full set once before a final summary.
4. Tests use `@effect/vitest` against real implementations. No mocks.
5. **Tests are fast and deterministic.** `pnpm run test:unit` (in-process) is the inner loop; `pnpm run test:system` covers real processes, browsers and workerd. Default timeout is 2 s; a longer one is set per test with the reason. No fixed sleeps: wait on signals (Deferred, Queue, events, a child's ready line) and make timers (leases, probation, polls) configurable or drive them with `TestClock`. No wall-clock or performance assertions: speed claims live in `bench/` scripts. Spawn a process only when the claim is cross-process, and share it across tests.

## Performance: measure first

Claims about speed or memory need numbers from a command you ran, on named hardware. The budgets are in [plans/03-harness.md](plans/03-harness.md#performance-budgets). Benchmarks live next to the code (`bench/`); keep before/after numbers in the change description.

## Plans

1. `plans/` holds the charter and topic plans with status tags (`MUST`, `DECIDED`, `PREFERRED`, `CANDIDATE`, `OPEN`, `DEFERRED`, `REJECTED`). Do not silently promote a candidate or weaken a `MUST`; ask.
2. Long runs keep a progress table with a "Resume here" line in the relevant plan; commit after each milestone.
3. `poc/` holds proofs of concept. Each has a README with what it proves, measured numbers and limitations. A PoC is evidence, not product code: port what survives into `packages/`.

## Delegation and recovery

1. Delegate independent, bounded parts to subagents when that improves coverage or speed. Give each a disjoint directory. Integrate and verify their results yourself.
2. After an interruption, inspect the workspace and transcript before resuming. Re-dispatch only work that actually stopped, with non-overlapping scope.
