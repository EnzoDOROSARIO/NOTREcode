---
name: migrate-dsh-plugin
description: Port a DSH/Cordis plugin (plugins/@dshfiles/*) to a notrecode plugin — map Cordis services, events, hooks and interceptors, dshx tools/settings/APIs, Host spans and client UI onto kernel operations, contributions, config Schemas, storage tables and Effect UI islands, then prove it with tests. Use when loading an existing DSH plugin unmodified is not possible, when a dshfiles plugin must be ported, or when deciding between adopt, port and fork.
---

# Migrate a DSH plugin to NOTREcode

DSH plugins are Cordis plugins: services injected by name, events emitted and intercepted, dshx contributions (tools,
settings, APIs) registered into official registries, a React client half placed in slots. notrecode has no Cordis: business
behavior is an **operation** in the kernel, extended by **contributions** in fixed phases, contracted with **Effect
Schema**, configured by a decoded **config Schema**, persisted through `@notrecode/storage-sqlite`, and displayed by an
**Effect UI island** (`src/ui/<feature>.ts`, contributed as data from `src/ui-metadata.ts`). The migration is a re-target,
not a copy: port the behavior and its tests, keep provenance, drop the plumbing Cordis/dshx owned. A port is not good
because dshfiles shipped it: its UI goes through `replicate-best` against the best product for the need (the Files
panel port was rebuilt from GitHub and VS Code on 2026-12-06), and its visual council, like any new screen.

Read [references/concept-map.md](references/concept-map.md) for the expanded mapping with source evidence, and
[references/worklog-prompt-stash.md](references/worklog-prompt-stash.md) for a migration that was actually done with this
skill (what was missing, and what to copy).

## When to use

1. First-milestone item 6 ("Load one existing DSH plugin unmodified, or migrate it with the migration skill"): try
   unmodified loading first (`notre dsh inspect <package>`, `plugins/dsh-compat`: real Cordis, five service stand-ins); migrate when the plugin depends on
   Cordis services no adapter provides.
2. A dshfiles capability is wanted in notrecode: port the Host behavior onto operations (`plans/03-harness.md` capability
   inventory is the worklist).
3. Not for: a native fork (`goal-tool`, `schedule` — they vendor upstream source to change one behavior). A fork means the
   seam was missing; in NOTREcode add the operation or phase hook and update the plan instead of vendoring.

## Where things are

| What                           | Path                                                                                                                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source plugins                 | `~/dev/dshfiles/plugins/@dshfiles/<name>/{README.md,src,package.json,dshx.config.ts,cordis.patch.yml}`                                                                                                                      |
| dshx authoring docs            | `~/dev/dshfiles/tooling/dshx/docs/guides/{host,settings,api,client,prompt,conversation}.md`                                                                                                                                 |
| dshx host hooks and registries | `~/dev/dshfiles/tooling/dshx/docs/guides/host.md`, `plugin-context.md`                                                                                                                                                      |
| notrecode kernel contracts     | `packages/kernel/src/{operation,contribution,plugin,kernel-service,invocation}.ts`, `packages/kernel/README`                                                                                                                |
| notrecode plugin examples      | `plugins/{threads,memory,instructions,observability,runs,agent-loop}/` (contracts + plugin + store + tests)                                                                                                                 |
| Storage, config, composition   | `plugins/storage-sqlite/src/index.ts`, `packages/runtime/src/{builtins,config}.ts`                                                                                                                                          |
| Agents get operations as tools | `plugins/agent-loop/src/tools.ts` (`toolNameOf`, JSON Schema of the input, no streaming operations)                                                                                                                         |
| UI contributions               | `plugins/<name>/src/{ui-metadata.ts,ui/<feature>.ts}` (a `SlotItem` whose `source` is `{ _tag: 'Island', module: '@notrecode/<name>/ui/<feature>' }`, then a `@effect/ui` component); shell: `apps/web/src/web/shell/root.ts` |
| Plans that decide the shape    | `plans/01-operations.md`, `plans/02-kernel-plugins.md`, `plans/03-harness.md`                                                                                                                                               |

## The mapping rule

Every DSH/dshx contribution is one of:

1. **Domain behavior** → an operation (+ its contribution), never a service method or an event listener.
2. **Observation/guard/decorator on someone else's behavior** → a contribution in `admit`/`prepare`/`around`/`finalize`/
   `observe`, with a `match`, never a `ctx.on` interceptor.
3. **State** → a `@notrecode/storage-sqlite` table + migration, behind operations.
4. **Configuration** → a plugin config Schema decoded in `setup` (or a `builtin(...)` entry's `config`), not a live
   Schemastery settings namespace.
5. **Infrastructure the entry point owns** (secrets, SQL, file system, usage store) → a `Context.Service` requirement of
   `setup`, provided once at the entry point; never a Cordis `inject` by name.
6. **Telemetry** → `Effect.withSpan` on the unit of work (or an `observe` contribution), typed fields and counts only.
7. **UI** → an Effect UI island (`src/ui/<feature>.ts`, a `@effect/ui` `Html.component(...).make` with `IslandEvents`),
   contributed as one `SlotItem` from `src/ui-metadata.ts` and placed by the shell; no React, no client registry of its own.

## Concept map (summary; full table with sources in references/concept-map.md)

| DSH / Cordis / dshx                                                                                                               | notrecode                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cordis service (`inject: ['storageDomain']`, `ctx.<service>`)                                                                     | Operation contract; state in a plugin-owned SQLite table; infrastructure as a `setup` requirement (`SqlClient`, `FileSystem`, `Secrets`, `UsageStore`)                                                                                                                                         |
| `defineDomain({ tables: { prompts: { valueSchema } } })` + `domain.table(...)`                                                    | `Migration` in `store.ts` + row Schemas decoded through the contract; one transaction per write                                                                                                                                                                                                |
| `ctx.on('event', handler)` (notification, projection)                                                                             | A query/subscription operation computed on read, or an `observe` contribution on the operation that produced the event; no event bus                                                                                                                                                           |
| `ctx.on('x', (input, next) => ...)` (interceptor/waterfall)                                                                       | `around` (retry/timeout/cache/rewrite), `prepare` (`Input → Input`), `finalize` (`Output → Output`), `admit` (`Verdict`), `observe` (tap); short-circuit is an explicit `respond`, never a forgotten `next()`                                                                                  |
| `ctx.serial`/`bail`/`waterfall`, `prepend`, ad-hoc `order` fields                                                                 | Closed band (`outermost … innermost`) + `before`/`after` by contribution id; two `impl` in one slot is a resolution error                                                                                                                                                                      |
| Cordis scope/isolation (`scoped`, per-session rows)                                                                               | `scope` on a contribution + the invocation scope chain (`installation < org < user < project < thread`); participants match via `match.participant`                                                                                                                                            |
| `defineTool({ name, parameters, output, execute })`                                                                               | An operation (`query`/`mutation`) with Schema input/output/error; the agent-loop derives the tool name (`prompts_save`) and JSON-Schema parameters; write descriptions say "Runs only when the user asked"                                                                                     |
| `defineApi({ id, methods: { state, save, remove } })` (Host API + client hook)                                                    | One operation per method (`query`/`mutation`/`subscription`); callers use the kernel/transport; no parallel API channel                                                                                                                                                                        |
| `method({ tool: { name, readOnly } })`                                                                                            | Not carried: every operation is tool-able; do not keep a second tool name, and make read vs write visible in the description/kind                                                                                                                                                              |
| `defineSettings({ namespace, schema, applies })`                                                                                  | `Schema.Struct` options decoded in `setup` (ESchema, not Schemastery); a runtime `builtin({ config: SettingsSchema })` entry exposes it as `plugins.builtin.<id>.config`; secrets become `secret:ALIAS` refs resolved by `Secrets`                                                             |
| dshx `hooks` (`promptAdmission`, `request`, `systemPrompt`, `retry`, `permission`, `toolBefore`, `toolAfter`, `shellEnv`, `http`) | Contributions on the operation at that seam (`agent.context`, `models.invoke`, the specific `fs.*`/`shell.*` operation, the HTTP plugin); if no seam exists, add an operation/phase and say so in the plan                                                                                     |
| Host span / `DshxPlugin.worker` / OTel GenAI spans                                                                                | `Effect.fn` + `Effect.withSpan` per unit (`<subject> <verb>`, ids/counts, no payloads) or an `observe` contribution; exporters are their own plugin                                                                                                                                            |
| `ctx.logger('name')`                                                                                                              | `Effect.log*` with `Effect.annotateCurrentSpan`; no logger service                                                                                                                                                                                                                             |
| `defineHost({ setup, tools, commands, prompts, apis, settings })`                                                                 | `definePlugin({ id, version, operations, setup })`: setup runs in the plugin's generation Scope, decodes config, migrates, returns contributions                                                                                                                                               |
| `cordis.patch.yml` (disable/insert rows)                                                                                          | Composition as data: enable/disable via `builtins` (runtime) or plugin files; order by bands, never by manifest order                                                                                                                                                                          |
| `dshx.config.ts` host/client entries, `dist/`, `dshx.features.json`                                                               | One TS package (`exports: "."`, `"./contracts"`), no build step (Node 24 runs `.ts`), vitest for tests                                                                                                                                                                                         |
| `native-fork.json` + vendored `src/native`                                                                                        | Port the delta onto notrecode contracts; never vendor native source (see `fork-policy.json` in dshfiles for why)                                                                                                                                                                               |
| React client (Slots, locales, composer actions, XState side-chat machines)                                                        | An Effect UI island: `src/ui/<feature>.ts` exports a `@effect/ui` component and `IslandEvents`, `src/ui-metadata.ts` contributes it as a `SlotItem` (`source: { _tag: 'Island', module: '@notrecode/<name>/ui/<feature>' }`); XState v6 for client machines; phone-first (390 px, 44 px targets) |
| Session projections / Conversation Definitions (e.g. turn-summary)                                                                | A query operation over stored messages/turn data (or a subscription); no projection registry                                                                                                                                                                                                   |
| `sessions.fork` (btw)                                                                                                             | A `threads.fork`-style operation the plan does not have yet: add the operation rather than forking a plugin                                                                                                                                                                                    |

## Procedure

1. **Pick a plugin whose logic maps to operations.** Best: small, self-contained, Host-side, persistent, with real tests
   (the proven example: `prompt-stash`'s shared library). Avoid native forks and pure-client plugins for the first proof.
2. **Inventory before coding.** Read `README.md`, `package.json`, `dshx.config.ts`, `cordis.patch.yml`, `src/`. List:
   injected services, `ctx.on` listeners, tools/commands/APIs/settings, storage domains, client entry, tests. Split the
   list into Host logic vs client UI; only the Host half is migrated first.
3. **Write the target shape as a table** (operation id, kind, input, output, error, match, phase/band; tables; config;
   UI). Domain-named ids (`prompts.save`), not API-method names (`state`/`save`).
4. **Create the package** in `plugins/<name>/`: `package.json` (name `@notrecode/<name>`, `exports` `"."` + `"./contracts"`,
   `workspace:*` for NOTREcode packages, `catalog:` for shared deps), `src/`, `test/`. Ask the lead for the manifest and
   `pnpm install` if the workspace is shared.
5. **Contracts first** (`src/contracts.ts`): `defineOperation` with Effect Schema input/output/error, `Schema.TaggedError`
   errors that carry `message` + `hint`, limits and enums as exported constants, a description an agent can act on, and a
   `version` when behavior is pinned. Keep the input JSON-encodable.
6. **Persistence second** (`src/store.ts`): `Migration[]` with stable ids, typed row Schemas, decode stored rows through
   the _contract_ Schemas so a bad row cannot enter the domain, one transaction per applied write, storage errors mapped
   to the contract error with a recovery hint.
7. **Port the pure logic verbatim** (scoring, matching, title derivation, ordering) with a provenance header naming the
   dshfiles file. Rework client-side validation that used to run in the browser into the operation's own check.
8. **Wire the plugin** (`src/plugin.ts`): `definePlugin({ id, version, operations, setup })`; decode the config Schema,
   `migrate({ plugin, migrations })`, then `contribute(op).impl({ name, strength: 'default', run })` per operation.
9. **Keep the public surface small** (`src/index.ts`): contracts + plugin + options. Do not re-export internals
   (`antislop/no-export-bag`).
10. **Tests** (`test/*.test.ts`, `@effect/vitest`, real SQLite, no mocks): behavior from the ported tests plus the new
    contract layers (stale revision, bounds, invalid input, restart, tool-schema shape). `TestClock` for timestamps; a
    temp DB file per test; 2 s timeout; no sleeps.
11. **Run the checks** (see checklist), then **README**: operations table, provenance (upstream package/version/MIT),
    design decisions and deltas, what was not migrated, tests.
12. **Prove the agent path**: the input Schema has a JSON-Schema form (`Schema.toJsonSchemaDocument(op.input)` decodes as
    `Schema.Record(Schema.String, Schema.Json)`), and the agent-loop tool name is derivable (`toolNameOf`). Streaming
    operations are never offered as tools.
13. **Register the composition only if asked**: a `builtin({ id, description, enabledByDefault, config, plugins })` entry
    in `packages/runtime/src/builtins.ts` is an integration change outside the migrated package.
14. **Record what the skill missed.** If a step was not in this file, add it here (and to the references) in the same
    change.

## Checklist

- [ ] Host logic separated from client UI; the client half is either an Effect UI island (`src/ui/<feature>.ts` +
      `src/ui-metadata.ts`) or explicitly "not migrated".
- [ ] Every DSH `ctx.on`/hook is an `admit`/`prepare`/`around`/`finalize`/`observe` contribution, or a query.
- [ ] No Cordis service name, event name or load-order assumption survives in the port.
- [ ] Operation ids are domain-named; kinds match (mutation writes, query reads, subscription only for live data).
- [ ] Effect Schema contracts; errors are `Schema.TaggedError` with `hint`; external data decoded once at the boundary.
- [ ] Plugin's own state in its own SQLite table; migration ids stable; one transaction per applied write; restart
      reload tested.
- [ ] Config decoded from a Schema with defaults; optional features switchable; secrets are `secret:ALIAS` refs.
- [ ] Contributions use `strength: 'default'` unless replacing someone else's `impl`; ordering by band/`before`/`after`.
- [ ] `node:*` imports absent; platform layers provided at the entry point (test harness may provide `NodeServices`).
- [ ] Spans on fetch/socket/process/long work with ids and counts only.
- [ ] Tests: `@effect/vitest`, real implementations, deterministic clocks, positive and negative cases, restart.
- [ ] `pnpm exec vitest run plugins/<name>` (3×), `pnpm run typecheck`, `pnpm exec oxlint plugins/<name>`,
      `oxfmt plugins/<name> --config .oxfmtrc.json`.
- [ ] README keeps MIT provenance and records deltas and gaps.

## Pitfalls

1. **`node:*` imports.** Use Effect platform services (`FileSystem`, `Path`, `effect/process`/`ChildProcess`,
   `effect/http`, `effect/socket`, `effect/crypto`, `@effect/sql-sqlite-node`). oxlint enforces it; a real gap gets one
   `oxlint-disable-next-line` with the reason at one adapter.
2. **Load order.** Cordis resolves by registration order and `prepend`; notrecode rejects it. Declare a band and
   `before`/`after`; two `impl` in the same slot/scope/strength is a `ResolutionError` — resolve with `overrides`, scope
   or strength.
3. **Forks.** A dshfiles native fork exists because a seam was missing. Port the delta; if notrecode lacks the seam, add an
   operation or phase hook and update the plan — never vendor `src/native` (that is the 28-fork failure notrecode exists to
   avoid).
4. **Interceptor semantics.** A Cordis waterfall listener that forgets `next()` silently vetoes the rest. In notrecode a
   short-circuit is explicit: return a result from `around`, or `Verdict.deny`/`ask` from `admit`. Never rely on a missing
   call meaning "deny".
5. **`Schema.Trimmed`/constraints only apply at the wire boundary.** `kernel.invoke` takes the typed input as-is;
   `invokeEncoded` decodes. If the store depends on the invariant, re-decode in the impl and fail with a typed error —
   otherwise a direct caller can persist a row that later fails to read.
6. **`Effect.provide` scoping in tests.** `makeKernel(...).pipe(Effect.provide(dbLayer))` closes the SQL client when that
   effect ends, so later calls fail with "database is not open". Provide the layer at the test/effect level
   (`Effect.provide(database)` once for the whole test), or `Layer.build` and `Effect.provideContext` when a second
   connection must outlive kernel creation (restart test).
7. **Lazy Cordis services.** `inject` resolves on demand and can be absent at runtime. In notrecode a missing setup
   requirement fails the plugin's setup (excluded with a diagnostic), so provide every service once at the entry point
   and keep requirements minimal.
8. **Live settings become reload-time config.** dshx settings apply live through the official provider. A notrecode plugin
   decodes its config in `setup`; a changed value needs a plugin reload. Say so in the README, and keep defaults.
9. **Supervision and disposal.** `ctx.effect(disposer)` and registry lifetimes become the plugin's generation `Scope`:
   acquire with `Effect.acquireRelease`/`acquireUseRelease` inside `setup` so resources end with the generation.
10. **Process-wide state across generations.** A feed or cache that must survive a reload belongs in a module-level
    `WeakMap` keyed by the shared service (`threads` keys by `SqlClient`); a `Ref` created in `setup` is per generation.
11. **Client-side logic that was only a UX affordance** (search matcher, default label, revision minting) must move to
    the operation, or the CLI/agent path diverges from the UI. Keep the matcher's exact semantics and port its tests.
12. **Timestamps and ids.** Use `Clock.currentTimeMillis` and `crypto.randomUUID()` (not `node:crypto`); never let the
    client own server state (ids, per-record revisions, timestamps) unless the upstream contract requires it, and if you
    persist a monotone revision, persist it rather than deriving it from editable rows.
13. **Bounds as outcomes, not exceptions.** A limit ("library full") is an expected domain outcome (`kind: 'limit'`);
    reserve typed errors for failures that give the caller a recovery path.
14. **JSON-schema tool inputs.** Keep input Schemas JSON-encodable; a `Schema.check` filter that cannot be represented is
    rejected at the boundary, so test `toJsonSchemaDocument` + decode, and let the agent-loop hide streaming operations.
15. **Random ids in search tests.** A subsequence matcher also scans ids; pin ids in tests or the match set varies.
16. **Provenance.** Keep the upstream MIT header/README note and the package version; dshfiles packages do not all ship a
    `LICENSE` file, so name the source package and version and cite the repo license when one is missing.

## Gaps found while proving this skill

These were missing here when `plugins/prompt-stash` was migrated; the walkthrough records the details.

1. **No end-to-end worked example existed.** Added [references/worklog-prompt-stash.md](references/worklog-prompt-stash.md)
   with the source inventory, the decision table, the deltas and the exact commands.
2. **"Config Schema" vs "runtime builtin" was ambiguous.** The plugin decodes its options Schema in `setup`; exposing it
   as installation config is a separate `builtin({ config })` entry, deliberately outside the package.
3. **Test-layer scoping was missing** (`Effect.provide` closing the SQLite client, and the two-connection restart test);
   added pitfall 6 and the harness shape in the walkthrough.
4. **No guidance on migrating client-owned server state** (dshx clients minted prompt ids/revisions and timestamps).
   Decision recorded: the operation owns ids, revisions and `updatedAt`; the library revision is persisted.
5. **No mapping for `sessionProjections`/Conversation Definitions** (`turn-summary`) or for `sessions.fork` (`btw`): a
   projection becomes a query/fold; a fork needs a new operation, and the turn-footer seam does not exist yet.
6. **No mapping for dshx tool names** (`method({ tool: { name } })`): notrecode derives tool names from operation ids; do
   not preserve the old tool name.
7. **No rule for the error-vs-outcome split** (conflict/limit as outcomes, failures as typed errors); added pitfall 13.
8. **Missing `LICENSE` in the upstream package** made provenance ambiguous; record package + version and ask upstream for
   a license file before vendoring further.

Found while porting `policies`, `references` and `agent-plan` ([plans/22-dsh-ports.md](../../../plans/22-dsh-ports.md)):

9. **A `ctx.tools.guard` on every tool** is `contributeEach({ select, build: admit })` over every operation; match the
   rule against the operation id _and_ its agent tool name (`toolNameOf`). Verdicts combine Deny > Ask, so no approval
   overrides it.
10. **`HostPrompt.context` / system-prompt sections** become a `finalize` on `instructions.resolve` that appends one
    document. The thread comes from `CurrentInvocation.scope.thread`; the agent loop resolves instructions in the
    thread's scope for that reason.
11. **A client half that loads data** is an Effect UI island, not a page module: `src/ui/<feature>.ts` exports a
    `@effect/ui` component (`Html.component({ name, model, message, events: IslandEvents }).make`) and
    `src/ui-metadata.ts` contributes it as a `SlotItem` whose `source` is `{ _tag: 'Island', module:
    '@notrecode/<name>/ui/<feature>' }`; the component's `Command.define` calls `KernelClient.invoke`. Test it as a
    component over real Html scenes (`@effect/ui/html/testing`, `Locator`) plus one assertion on the metadata the plugin
    contributes — no module loader, no mocks (`plugins/inbox/test/push-ui.effect.test.ts`).
12. **Do not name an input field `input`** (or `json`, `yes`, `help`…): `--input` is the generated CLI's reserved flag for
    the whole JSON input (`apps/cli/src/exposed/plan.ts` `reserved`), so the field becomes `--input-value`; upstream's
    `arguments` is a better name anyway.
13. **Coexistence with the compat import**: a port uses its own ids; check it against `DshNaming.operationIdOf` for the
    upstream tool names (`plugins/dsh-compat/test/native-ports.test.ts`).

## Verify the result

```sh
pnpm exec vitest run plugins/<name>            # 3×, all green
pnpm run typecheck                             # tsrs, 0 errors
pnpm exec oxlint plugins/<name>                # 0 errors/warnings
pnpm exec oxfmt --check plugins/<name> --config .oxfmtrc.json
```

Then read `plugins/prompt-stash` as the reference implementation: `contracts.ts` (operations + errors), `store.ts`
(migration + typed rows), `library.ts` (ported logic + CAS + revision), `plugin.ts` (config + contributions), `test/`
(behavior, restart, tool shape), `README.md` (provenance, deltas, not-migrated).
