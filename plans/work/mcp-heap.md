> Status (2026-11-27): **Partly landed**. A (stale manifest only), B (tools.ids): swoxurtm, zlwkqnkr; no independent C landing confirmed.

# Plan: mcp-heap — idle REPL pays ~8 MB for a CLI manifest it rewrites on every boot; agents pay the same per model call

Base: `main@origin` cd71de30 (measured on 0e20f893, its descendant). Workspace per chunk: `node tooling/agent-workspace/main.ts <name>`.

## 1. Root cause (measured 2026-11-26 00:00–00:46, this Mac, Node 24, load average 22–65)

Not mcp's own state. `runRepl` forks `exposedManifest.follow(kernel)` (`apps/cli/src/commands/repl.ts:118`), which on
**every** generation, the first one included, calls `write` (`apps/cli/src/exposed/manifest.ts:171`): `tools.list {}` →
`jsonSchemaOf` of input **and** output for all 271 exposed operations (542 `Schema.toJsonSchemaDocument` calls), an
`explain` per operation, a 271 KB JSON write. It runs right after the prompt and is unconditional: the cached manifest is
not compared first. With `mcp` off, `tools.list` is not registered, `write` fails at once, nothing is built.

Evidence (bundle from `/tmp/rss-p/tools/build-map.mjs`, `node --max-semi-space-size=2 mao.mjs --profile minimal repl`,
footprint `footprint -p` at prompt + 3 s, 5 interleaved runs; heap via `v8.getHeapSpaceStatistics` before/after `gc()`):

| Variant (REPL idle) | phys_footprint MB | median | heapUsed MB | old used after gc |
|---|---|---|---|---|
| mcp on (main) | 81 85 84 85 80 | **84** | 44–47 | 28.2 |
| mcp off | 65 69 70 69 69 | **69** | 31–35 | 22.8 |
| mcp on, `follow` skips when manifest key + generation match (prototype) | 75 68 78 76 76 | **76** | 36–41 | 26.7 |
| mcp on, `follow` disabled (upper bound) | 73 75 76 74 72 | **74** | 36–40 | 26.7 |

1. Trace (`PROTO_TRACE` counters in the scratch build): first `jsonSchemaOf` stack = `listTools` ← `write`; stderr shows
   `mao › PROTO tools.list {}` (prompt, then the call). `write` = 296 / 464 / 621 ms, 542 schemas, +5.4–6.6 MB heapUsed.
   With `follow` disabled: **0** schema builds and 0 `tools.list` calls until the first turn.
2. Heap snapshots (SIGUSR2, full GC; `/tmp/mcp-heap/hs.py` class diff): on 36.34 MB vs off 33.50 (+2.8 MB live: `array`
   +420 KiB, `Object` +5 204, closures — Effect's per-AST memo caches `toEncoded`/`toType`/`flip`, `SchemaAST.ts:4752,4801,4841`,
   WeakMaps keyed by module-level ASTs, so they never die). follow-disabled vs off: 33.56 vs 33.50 → **no live delta left**.
   The other ~6 MB is transient garbage + the old-space high-water mark V8 keeps committed (footprint does not drop after gc).
3. Remaining ~5 MB (74 vs 69, not live): mcp's code + boot-time garbage. Not pursued (≈ 68 KiB code, lazy-plugins §1).
4. Suspects (b) 154 admit guards, (c) 256-event ring, (d) harness-exposures: **ruled out** (no live delta once follow is off).

Same waste elsewhere (code read, not measured ⚠): agent-loop `catalogOf` (`plugins/agent-loop/src/deferred.ts:24-38`)
invokes `tools.list` with `@exposed` on **every model call** and every `tools.search` scope, building 2×N JSON Schemas to
keep only the ids; `tools.search` (`plugins/mcp/src/search.ts:103`) builds them to rank on id + description only;
the runtime server (`packages/runtime/src/server.ts:152` `refreshTools`) builds them per generation for ids only.
webmcp (`plugins/webmcp/src/bridge.ts:150`) builds schemas per page connection only: already lazy, no change.
The MCP server endpoint (`plugins/mcp/src/server.ts:219` `sync`) builds and retains them at `mao serve` boot: CANDIDATE, §6.

## 2. Chunks (independent files; A and B can run in parallel; C waits for rss.md to land)

| Chunk | Executor | Owns |
|---|---|---|
| A — manifest refresh only when stale | flash-1 | `apps/cli/src/exposed/manifest.ts`, `apps/cli/test/manifest-refresh.test.ts` (new) |
| B — ids without schemas (`tools.ids`) | flash-2 | `plugins/mcp/src/{contracts,catalog,search,plugin}.ts`, `plugins/mcp/README.md`, `plugins/agent-loop/src/deferred.ts`, `plugins/agent-loop/test/tool-search.test.ts`, `packages/runtime/src/server.ts` |
| C — bench gate | lead, after rss.md (x-rss) lands | `bench/perf-budgets-2026-11-25/rss.ts` |

### Chunk A — `follow` rewrites the manifest only when it is stale

A1. `apps/cli/src/exposed/manifest.ts`: add a narrow stamp codec next to `ManifestJson` (L44):
```ts
const ManifestStamp = Schema.fromJsonString(Schema.Struct({ format: Schema.Literal(5), key: Schema.String, generation: Schema.String }))
```
(Struct ignores the other keys on decode; it avoids decoding 271 operations' `Schema.Json` just to compare two strings.)

A2. Same file: add `refresh` (exported through `exposedManifest`) and make `follow` use it:
```ts
/** `write` unless the manifest on disk was written for this signature and this generation: a REPL boot then builds nothing. */
const refresh = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const where = yield* locate
    const generation = yield* kernel.generation
    const stamp = yield* Effect.option(Effect.flatMap(fs.readFileString(where.file), Schema.decodeUnknownEffect(ManifestStamp)))
    if (Option.isSome(stamp) && stamp.value.generation === generation.identity && stamp.value.key === (yield* signature(where))) return
    yield* write(kernel)
  })
```
(get `fs` from `FileSystem.FileSystem` inside the gen like `read` does). In `follow` replace `write(kernel).pipe(` with
`refresh(kernel).pipe(`. Export: `export const exposedManifest = { load, write, refresh, follow, inspect }`.
Do not change `write`, `load`, `serve.ts`, `repl.ts`, `plugins.ts`.

A3. Test `apps/cli/test/manifest-refresh.test.ts` (new, in-process, `it.live` + `Effect.scoped` + `NodeServices.layer`):
1. Scratch dirs: `fs.makeTempDirectoryScoped()` → `home`, `project`; provide
   `Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, MAOCODE_HOME: home, MAOCODE_PROJECT: project } })))`
   (same pattern as `apps/cli/test/w2.test.ts:51`).
2. Kernel: `makeKernel([listing])` where `listing = definePlugin({ id: 'listing', version: '1.0.0', operations: [toolsList], setup: Effect.succeed([contribute(toolsList).impl({ name: 'count', run: () => Effect.sync(() => { calls += 1; return { tools: [], resources: [] } }) })]) })`
   (`toolsList` from `@maocode/mcp/contracts`; a real plugin, not a mock; `plugins.list` absent is handled by `originsOf`).
3. `yield* exposedManifest.refresh(kernel)` → `calls === 1` (no manifest yet).
4. `refresh` again → `calls === 1` (fresh: key and generation match). **This is the assertion that fails before.**
5. `fs.writeFileString(path.join(home, 'config.json'), '{}')` → `refresh` → `calls === 2` (stale key rebuilds).
Before-failure: implement A2 first as `const refresh = write` (export only), run the test → step 4 fails with
`expected 2 to equal 1`; then put the real body in → passes. Paste both outputs in the report.
Check: `pnpm exec vitest run apps/cli/test/manifest-refresh.test.ts` → 1 passed.

A4. Regression net: `pnpm exec vitest run apps/cli/test/generated.test.ts` (manifest cache tests) → all pass
(system-ish, ~30 s; rerun alone on timeout).

A5. Measure (optional for Flash, required for lead): build both bundles, interleave 5 runs each, a primed home per bundle
(each bundle's chunk path is in the key, so two bundles sharing a home rewrite each other's manifest — trap §5.4).
Expect main ≈ 84, chunk A ≈ 74–76 MB.

### Chunk B — `tools.ids`: the exposed ids without JSON Schemas

B1. `plugins/mcp/src/contracts.ts`, after `toolsList` (L99-106):
```ts
export const toolsIds = defineOperation({
  id: 'tools.ids',
  kind: 'query',
  description: 'The operation ids tools.list would list for the same input, without building their JSON Schemas: for callers that only need ids.',
  input: ToolsListInput,
  output: Schema.Struct({ operations: Schema.Array(Schema.String) }),
})
```
Add `toolsIds` to `operations` (L442) after `toolsList`. Do not mark it exposed (no `harness-exposures.ts` entry).

B2. `plugins/mcp/src/catalog.ts`: split `listTools` (L97-137) without changing its output:
1. `selectTools(input)` = today's body up to `tools`, but returning
   `{ entries: ReadonlyArray<{ readonly operation: AnyOperation; readonly exposure: ToolExposure | undefined }>, resources }`
   (filter `isUnaryOperation` here instead of inside `describeTool`).
2. `listTools(input)` = `selectTools` then `entries.map(e => describeTool(e.operation, e.exposure))`.
3. `listToolIds(input)` = `selectTools` then `{ operations: entries.map(e => e.operation.id) }`.
4. `describeTool` keeps its `undefined` return only if still needed; prefer non-optional now that `selectTools` filters.

B3. `plugins/mcp/src/search.ts`: `searchTools` reads only `operation`, `kind`, `description`. Change its parameter to
`ReadonlyArray<{ readonly operation: string; readonly kind: 'query' | 'mutation'; readonly description: string }>`
and build that from `selectTools(scope).entries` (`kind`: `operation.kind === 'query' ? 'query' : 'mutation'`;
`description`: `operation.description ?? operation.id`). Output unchanged.
Check: `pnpm exec vitest run plugins/mcp/test/search.test.ts plugins/mcp/test/surface.test.ts plugins/mcp/test/server.test.ts` → pass.

B4. `plugins/mcp/src/plugin.ts` contributions (after L223): `contribute(toolsIds).impl({ name: 'registry', run: listToolIds })`;
import `toolsIds` and `listToolIds`.

B5. `plugins/agent-loop/src/deferred.ts` `catalogOf` (L24-38): `registered(toolsIds.id)`, `kernel.invoke(toolsIds, …)`
with the same input, then `listed.operations` instead of `listed.tools.map(tool => tool.operation)`. Import from `@maocode/mcp/contracts`.

B6. `packages/runtime/src/server.ts` `refreshTools` (L152): `invokeEncoded('tools.ids', {})`; `ToolIds` (L80) becomes
`Schema.Struct({ operations: Schema.Array(Schema.String) })`; map `list => new Set(list.operations)`.

B7. Test in `plugins/agent-loop/test/tool-search.test.ts` (new `live(...)` in the `deferred tools` describe):
plugin `const counting = definePlugin({ id: 'count-list', version: '1.0.0', operations: [], setup: Effect.succeed([contribute(toolsList).observe({ name: 'count', tap: event => Effect.sync(() => { if (event._tag === 'Started') listCalls += 1 }) })]) })`
(observe pattern: `plugins/agent-loop/test/harness.ts:217`); session with `plugins: [catalogPlugin, counting]`;
`startThread`, `kernel.invoke(agentTools, { threadId })` → assert `before.catalog.size >= 12` **and** `listCalls === 0`.
Before-failure: write the test before B5 → `expected 1 to equal 0` (or more); after B5 → pass.
Check: `pnpm exec vitest run plugins/agent-loop/test/tool-search.test.ts` → all pass.

B8. `plugins/mcp/README.md` operations table (near L23): one row
`| \`tools.ids\` | query | The ids \`tools.list\` would list, without JSON Schemas (agent-loop's catalog, the server's \`@tools\`). |`.

B9. Regression net: `pnpm exec vitest run plugins/mcp plugins/agent-loop packages/runtime/test` (rerun a timeout alone),
`pnpm exec vitest run apps/cli/test/mcp.test.ts apps/cli/test/contract.test.ts`.
If a conformance/contract check flags `tools.ids` (description, error hint, exposure), fix the contract, not the check.

### Chunk C — bench gate (lead, after `.tmp/plans/rss.md` lands; rss.ts is that executor's file until then)

C1. `bench/perf-budgets-2026-11-25/rss.ts`: idle variants take an env; add `{ name: 'node bundle, mcp off', command: [node, bundle], home: <second home> }`
whose home holds `config.json` = `{"plugins":{"builtin":{"mcp":{"enabled":false}}}}`; record both footprints. The gap
(expected ≤ 5 MB after A, 15 MB before) stays visible per run. No test asserts it (AGENTS.md: speed/memory claims live in bench/).

## 3. Do NOT touch

Other session: `apps/web/**`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa/**`.
rss.md executor: `apps/cli/src/main.ts`, `apps/cli/src/lkg/shim.ts`, `apps/cli/test/cli.system.test.ts`, `bench/perf-budgets-2026-11-25/rss.ts`.
Lead: `plans/**`. Also untouched here: `apps/cli/src/commands/{repl,serve,plugins}.ts`, `plugins/mcp/src/{server,surface,harness-exposures}.ts`,
`plugins/agent-loop/src/tools.ts`, `packages/kernel/**`. Chunk A never edits chunk B's files and the reverse.

## 4. Done criteria (per chunk, then once overall)

1. A: `pnpm exec vitest run apps/cli/test/manifest-refresh.test.ts apps/cli/test/generated.test.ts` → all passed; before-run output shows step 4 failing.
2. B: `pnpm exec vitest run plugins/agent-loop/test/tool-search.test.ts plugins/mcp/test` → all passed; before-run shows `listCalls` ≠ 0.
3. Overall once: `node --run typecheck`, `node --run lint` (ratchet: no cap raised; knip: `toolsIds`/`listToolIds`/`refresh` all imported somewhere), `node --run fmt:check`, `node --run test:unit` → exit 0.
4. Lead: A5 numbers (5 interleaved runs, `uptime`), commit messages carry before/after footprint.

## 5. Traps

1. Load average here was 22–65: footprint swings ±6 MB per sample. Interleave variants, ≥ 5 runs, report medians + `uptime`.
2. `node --run <script>`, not `pnpm run`; `node --run x -- args`. Default test timeout 2 s: an `it.live` building a kernel
   may need a per-test timeout with a reason; `generated.test.ts` already sets its own.
3. Do not assert memory or time in tests; `calls`/`listCalls` counters prove the behavior.
4. Manifest file name = hash of the project path; key contains the CLI chunk path. Two bundles (or a test and a manual run)
   sharing one `MAOCODE_HOME` + project rewrite each other's manifest: my first "skip" measurement was void because of it.
5. Do not cache JSON Schemas per operation (WeakMap) as a "fix": it trades CPU for the very retained heap this task removes.
6. A REPL whose manifest is stale (first run after an upgrade or a config edit) still pays the write once (+2.8 MB live
   memo caches, high-water ≈ +6 MB). Accepted; §6.2 is the follow-up if it matters.

## 6. Not in this plan (CANDIDATE, measure first)

1. `mao serve` MCP endpoint `sync` (`plugins/mcp/src/server.ts:219`) builds and keeps every `ToolDescriptor` incl.
   `outputSchema` from boot: sync lazily on the first MCP session and drop `outputSchema` from the retained map.
   Measure `mao serve` idle footprint with/without an `mcp` route first.
2. `write` asks `tools.list` for output schemas it discards: give the manifest `tools.describe`-like input-only listing.
3. agent-loop `toolsetFor(ids)` (`plugins/agent-loop/src/tools.ts:13` `parametersOf`) builds the input schema of every
   catalog tool per model call to estimate `catalogTokens`; measure a scripted 3-step turn before touching it.

## 7. Scratch evidence (removed)

Workspace `agent-p-mcp` (prototype = A2 using the full `read`, plus `PROTO_TRACE` counters) was discarded and removed.
Scripts and snapshots kept outside the repo: `/tmp/mcp-heap/{run.sh,probe.sh,probe.mjs,hs.py,build-map.mjs}`, `/tmp/mcp-heap/snaps/{on,off,nofollow}`.
