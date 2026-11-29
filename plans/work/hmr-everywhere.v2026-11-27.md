# Plan: hmr-everywhere — state-keeping hot reload on every surface

Planner: p-hmr-everywhere (Claude Opus), 2026-11-27. Base `main@origin` = `65450326`, read in workspace
`agent-p-hmr-everywhere` (removed at the end). Request (user, 2026-11-27): "Just like we have first-class HMR for the web UI
and the host, we should also have it for the TUI, ideally for MCP too; basically for everything." Rule: AGENTS.md
architecture rule 6 (hot reload is make-before-break and reversible). Measurements: Apple M4, installed `mao 0.0.1`
(nix bundle), **load average 22–27** from other agents, scratch `MAOCODE_HOME` per run; scripts in §8.

## Progress

Read from the code on 2026-11-29, not from the chunk list: each row names what proves it in this revision.

| Chunk | Status | What proves it | Where |
| --- | --- | --- | --- |
| H1 MCP notifies every catalog change; HTTP sessions survive | LANDED | `tools/list_changed` for additions, removals and surface moves; a session calling a new tool without re-initializing | `plugins/mcp/src/server.ts`, `plugins/mcp/test/http-session.test.ts` |
| H2 TUI follows generations, keeps its state | LANDED | a generation re-reads the catalogs and leaves the draft, scroll and open thread alone | `apps/tui/src/app/update.ts`, `apps/tui/test/generations.test.ts` |
| H3 TUI code swap: validate, swap, carry, probation, revert | LANDED | a candidate that cannot draw keeps the running code; a defect within probation reverts and replays | `apps/tui/src/hot/swap.ts`, `apps/tui/test/hot-swap.test.ts` |
| H4 in-process `mao tui` / `mao repl` watch plugins and config | LANDED | a plugin file written by another process, and a `config.json` edit, apply without a restart | `apps/cli/src/long-lived.ts`, `apps/cli/test/long-lived-reload.test.ts` |
| H5 `mao server reload` make-before-break | LANDED | the replacement boots while the old runtime serves; a failed boot keeps the old entry registered; the old entry drains | `apps/cli/src/shared-server/projects.ts:reload`, `apps/cli/test/shared-server-reload.test.ts` |
| H6 `mao tui --hot` module source | LANDED | two saves of a fixture screen each publish a candidate; the bundles carry no Vite code | `apps/tui/src/hot/{entry,channel,vite-source}.ts`, `apps/tui/test/hot-source.test.ts`, `apps/tui/test/bundle.system.test.ts` |
| H7 plugin-contributed TUI screens | LANDED | a plugin's `maocode.tui` row lists its screen and loads its module on first open | `apps/tui/src/app/screens/index.ts`, `apps/tui/src/app/screens.gen.ts`, `apps/tui/test/screens-registry.test.ts` |
| H8 multi-file local plugins | LANDED (opt-in) | with `plugins.imports: 'closure'` an edit to a file a plugin imports is a new version that answers the new code; a broken helper keeps the serving generation; a version that throws on probation is reverted | `packages/plugin-host/src/{closure,module-graph}.ts`, `packages/plugin-host/test/{closure,imports}.test.ts` |
| H9 built-in code HMR in dev | OPEN (`CANDIDATE`) | nothing; §3.5, and it is the one chunk that says "ask before starting" | — |
| H10 swap latency bench per surface | LANDED | a save → the MCP client's `list_changed` and a `tools/list` holding the tool: 49 ms median; → a TUI palette frame listing it: 101 ms median (5 samples each, 2026-11-29) | `bench/perf-budgets-2026-11-25/hmr-surfaces.ts`, [plans/03](../03-harness.md#performance-budgets) |

**Resume here: H9**, and only with the user's go-ahead — every other chunk is landed. The TUI-module half of H10 (a save of a
TUI source, `--hot`, → the frame that shows it) is not in the bench yet: it needs the fixture root `hot-source.test.ts`
writes, and the loader latency it would add is already covered by `apps/tui/test/hot-source.test.ts`. H8 is landed behind a setting, with two limits recorded in
[31-deferred.md](../31-deferred.md): a helper imported by two plugins refreshes only in the plugin that reloaded, and
`plugins.revert` restores plugin files but not their helpers (`imports: 'closure'` writes the plugin files back instead,
because the loader runs what is on disk).

## 1. Answer: per-surface status

Three kinds of reload, kept apart on purpose:
1. **Data HMR**: a plugin generation changes (file save, install, enable, config edit) and a long-lived surface re-derives
   what it shows from the new generation, keeping its own state. Production feature.
2. **Code HMR**: maocode's own source of a surface (a TUI screen, a built-in plugin) changes and the running process swaps
   the module. Development feature (`--hot`), never in the bundle.
3. **Process swap**: a new build replaces the process (shared-daemon slots, `mao serve` rebind). Blue/green across processes.

| Surface | Data HMR today | Code HMR today | Restart cost (measured) | Gap |
| --- | --- | --- | --- | --- |
| Kernel plugin generations | ✓ make-before-break swap, drain, probation, auto revert, `plugins.revert`, history by hash (`packages/kernel/src/kernel.ts:537`, `packages/plugin-host/src/plugin-host.ts:151,506`) | n/a (plugin files are the code) | plugin save → new generation serves: 97.5 ms median (plans/03 budget row) | only `*.plugin.ts` events (`plugin-host.ts:537`); helper files a plugin imports are neither watched nor re-imported (cache-busting `?v=<hash>&n=` on the plugin URL only, `:350`); built-ins not hot; no state handoff beyond "keep state outside `setup`" |
| Config live reload | ✓ `config.json`/profiles watched → `LiveConfig.apply` → one generation (`packages/runtime/src/profiles.ts:777`, `config-store.ts:107`); `trust.json` watched | — | — | **only when the runtime's plugin load is `watch` or profile is `server`**: in-process `mao tui`/`mao repl` boot with `once` (`apps/cli/src/runtime.ts:95-119`), so neither plugin files nor config edits from another shell apply until restart |
| Web UI | ✓ `ui.contributions` re-register per generation (`apps/web/src/web/main.ts:578`), palette re-reads `tools.list` per open (`:707`), page agent follows `tools.surface` (`page-agent.ts:103`), docklayout keeps panel state across kind re-registration (`packages/docklayout/src/update.ts:458`) | ✓ dev only: Vite HMR (`apps/web/src/dev.ts:225`) | page reload | plugin islands are bundled at build time (`plugin-ui.ts:15` "Island … is not bundled; rebuild the web app"): a newly installed third-party plugin's web UI needs a web rebuild (owned by `plugin-ui.md`) |
| TUI (`apps/tui`) | ✗ `Connection` has no generation stream (`packages/sdk/src/connection.ts:11`); palette tools load once (`update.ts:193,355` load only while `tools === null`); `unavailable` features stay hidden; screens are a static list (`app/screens/index.ts:17`) | ✗ `step`/`view`/screens statically imported (`runtime.ts:1-14`) | first frame 46 ms, connected 176 ms (bundle, `apps/tui/artifacts/startup.txt`), **plus lost: composer draft, pastes, open thread, scroll, overlay, open screen** | everything |
| MCP server (stdio and HTTP) | ✓ catalog follows `kernel.generations` (`plugins/mcp/src/server.ts:389-396`); advertises `tools.listChanged: true` (checked: `initialize` reply); added/changed tools send `tools/list_changed` (Effect `addTool`, `effect/src/ai/McpServer.ts:1293`); HTTP app built once per path so sessions survive generations and rebinds (`packages/runtime/src/server.ts:239-247`) | ✗ | `mao mcp serve` spawn → `tools/list` answered: **median 1197 ms** (1017–1778, n=5), and the client must re-initialize | **a removed tool sends no `list_changed`** (`server.ts:353` only notifies when the surface moved and nothing was added; the test tolerates silence: `test/server.test.ts:91` `timeoutOption`); resources removal same; no test that an HTTP session id survives a generation |
| CLI REPL | ✓ generated commands follow generations (`apps/cli/src/commands/repl.ts:25`, `exposed/manifest.ts:340`) | ✗ | (one-shot boot `threads list`: median 637 ms, 488–1633) | in-process REPL does not watch (row 2); REPL loop code not hot (low value, §3.6) |
| `mao serve` routes | ✓ `@tools` grant follows generations (`server.ts:287-308`); config change → `server.update`, rebind make-before-break (`:313-330`); web app behind a `Ref` | ✗ | spawn → `/health` 200: **median 1033 ms** (935–1464); WebSocket clients reconnect | none for data; code = process swap |
| Shared daemon | ✓ project runtimes boot with `pluginLoad: 'config'` (watch) (`shared-server/projects.ts:264`); a new build gets a new slot, the old one drains (`build-id.ts`) | ✗ | not measured (≈ one project boot, ≈ `serve`) | **`mao server reload <project>` is break-before-make**: `closeEntry` then `boot` (`projects.ts:397-412`), so attaches/calls in that window fail and a broken config leaves no runtime |
| agent-runtimes | ✓ each turn spawns the official CLI (new binary per turn); options per generation | n/a | — | none |
| skills, instructions | ✓ read from disk per call (`plugins/skills/src/plugin.ts:58,99`; instructions mtime+size cache, `document-cache.ts:32`) | n/a | — | none (skills are not MCP prompts, so no `prompts/list_changed` owed) |
| Generated CLI command table | ✓ manifest rewritten per generation (`manifest.ts:340-343`); every `mao …` is a new process | n/a | — | none |
| Exposure groups | ✓ `server.expose` is config → live | ✗ the group table is source (`packages/runtime/src/exposure.ts:549`) | restart | maocode-dev only; covered by §3.5 if ever needed |

## 2. What was checked, beyond the table

1. Cross-process plugin drop while `mao mcp serve` runs (`hot-mcp.mjs`, §8): the plugin host saw the new file in < 0.5 s
   and recorded a version (`plugins history` #2–#5), but **rejected** it: `Cannot find package '@maocode/kernel' imported
   from $MAOCODE_HOME/plugins/greet.plugin.ts`. The installed binary gives home plugin files no resolution for
   `@maocode/*`. Not an HMR defect, but it blocks the user-visible "drop a plugin, the MCP client sees it" path
   (lead: file separately, §7). In-repo tests resolve it (acceptance `04-hot-reload-during-active-run.test.ts`).
2. Restart numbers above are cold boots of the bundle; the swap numbers they compare against are the 97.5 ms plugin-HMR
   median and the < 500 ms budget in plans/03.

## 3. Design

### 3.1 One contract per kind

1. **Data HMR = "follow generations".** Every long-lived surface subscribes to the generation stream it already can reach
   (`kernel.generations` in process, `client.generations` over the transport, `packages/transport/src/client.ts:548`) and
   re-runs only its catalog reads. Its own state (drafts, scroll, sessions, panels) is never rebuilt. The kernel already
   guarantees make-before-break and revert; the surface only must not cache a catalog forever.
2. **Code HMR = Elm/Erlang swap at our layer, Vite only as the module loader.** The running loop keeps the Model and the
   previous module set. A candidate is imported and **validated while the old code still serves** (migrate the model,
   draw one frame off-screen), then the function references swap, then a **probation** window reverts on the first
   defect. Vite's runner disposes before importing (prior-art §4 item 3), so the make-before-break guarantee lives in our
   swap, not in Vite.
3. **Process swap = drain.** Already the model for shared-daemon builds and `serve` rebinds; extend it to
   `server reload` (H5).

### 3.2 TUI

1. **Follows generations (H2).** `Connection` gains an optional `generations?: Stream<GenerationInfo>` (optional: eight
   other implementers, `fleet`, `relay`, `carrier-iroh`…, need not change). `kernelConnection` and the SDK client fill it.
   The TUI adds a `Generations` subscription (same reconcile path as `Inbox`, `runtime.ts:83-96`) and a `Generation` Msg:
   `update` clears `unavailable`, sets `tools = null` and re-issues the loads that were done (tools, agents, models,
   open screen with its row/section, open thread's context/goal/review), and touches nothing else.
2. **Code swap (H3).** `runTui` reads `step`/`view` through one `current` reference and accepts
   `hot?: Stream<HotCandidate>`, `HotCandidate = { label, modelVersion, step, view, migrate? }`. Per candidate:
   1. Model: same `modelVersion` → keep; else `migrate(old)` when given; else **carry** the durable slice (composer,
      pastes, open thread, focus, timeline scroll/expanded) decoded with an Effect Schema from the old model into
      `TuiModel.initial` and re-issue `Connect` (rule 5: the old model is `unknown` to the new code).
   2. Validate: `view(candidateModel, theme)` inside a try. A throw keeps the running code and model, banner
      "kept the running TUI code: <error>; fix <file> and save again".
   3. Swap: `current = candidate`, `previous = old`, force a full repaint (`previous = undefined` as on resize).
   4. Probation (N messages or a configurable duration, `TestClock`-driven in tests): a defect in `step`/`view` reverts
      to `previous` and **replays** the messages since the swap through the old `step` (Elm debugger style; bounded log),
      banner "reverted <label>".
   `runtime.ts` itself (the reloader), input decoders and the terminal enter/exit are never swapped (dshfiles "never" class).
3. **Module source (H6, dev only).** `mao tui --hot` starts Vite with `createServerModuleRunner` (vite 8.3, `@experimental`)
   over `apps/tui/src`, `hot/entry.ts` re-exports the candidate and self-accepts; each accepted update becomes a
   `HotCandidate`. Dynamic import of `vite` only on `--hot`; the bundle test asserts no `vite` in the TUI/CLI bundle.
4. **Contributed screens (H7).** A plugin contributes a declarative `TuiScreen` (Schema) through `ui.contributions`
   (`surface: 'tui'`): operation + input template, row fields by JSON pointer, actions (`key`, `operation`, input pointers,
   `confirm`, `after`). The TUI maps it onto `ScreenSpec` and re-reads it on each `Generation` (H2), so installing a
   plugin adds its screen to the palette without a restart. Functions stay for the built-in screens.

### 3.3 MCP

1. Notify on every catalog delta (H1): additions (already, via `addTool`), **removals** and surface moves send one
   `tools/list_changed`; resources likewise send `resources/list_changed`.
2. Sessions: stdio is one process; HTTP sessions live in the per-path app cached across generations and rebinds. Prove it
   with a test (same `Mcp-Session-Id`, no re-initialize, new tool callable).
3. Clients that ignore `list_changed` (Codex, Cursor ⚠ issues in prior-art §7) still reach a new tool through the
   progressive surface's `tools.search`/`tools.call` meta tools (`server.ts:368` `metaCall`). Document this as the fallback.

### 3.4 Long-lived CLI surfaces (H4)

`mao tui` and `mao repl` in process boot with `pluginLoad: 'config'` (default `watch`) like `mao mcp serve`, `mao serve`
and the daemon, so plugin files and config edits from another shell apply live. Cost gate: measure REPL idle
`phys_footprint` and time to prompt before/after (budget: idle REPL Node < 80 MB, plans/03).

### 3.5 Host code HMR for built-ins (H9, CANDIDATE)

In `mao dev`/`--hot`, built-in plugin modules load through the same ModuleRunner; a changed built-in module yields a new
`Plugin` object and the profile calls `kernel.reload` with it. The kernel already does make-before-break, probation and
revert per generation, so no new swap logic. Promote the H6 runner adapter to a shared place only when this second
consumer lands (AGENTS "share only with real callers").

### 3.6 Not doing

1. REPL loop code HMR: `REJECTED` for now. The REPL is line-oriented; a restart loses nothing the terminal and the thread
   store do not keep, and generated commands already follow generations.
2. Per-plugin state handoff (Erlang `code_change`): `DEFERRED` until a plugin needs it; today's rule "state lives in
   services outside `setup`" covers the known cases (`apps/web/src/server/demo-tool.ts:7`). Reopen when a plugin loses
   user-visible state on reload.
3. Bun `--hot`: Bun-only, whole-graph re-run, no rollback.

## 4. Reference log (adopt / adapt / reject)

Full notes with line citations: subagent report (scratch, not versioned; key lines rechecked by the planner where marked ✓).

| Item | Source | Verdict | Why | Lands |
| --- | --- | --- | --- | --- |
| `import.meta.hot` accept/dispose, propagation, full-reload fallback | vite 8.3 `types/hot.d.ts:8-25`, vite.dev/guide/api-hmr | adapt | boundaries and `hot.data` fit; full reload = our "carry" fallback | H6 |
| `createServerModuleRunner` (server-side HMR, own module cache) | vite 8.3 `dist/node/index.d.ts:3866-3885`, `module-runner.js:520-542` | adopt as loader only | public API, flat memory, but disposes before importing and has no rollback → swap stays ours | H6, H9 |
| Cache-busting `?v=` imports | opencode `packages/plugin/src/source.node.ts:8-51`; maocode `plugin-host.ts:350` | reject for new surfaces | leaks a module record per reload (dshfiles measured +1.01 MB never reclaimed, `hmr-gate/docs/host-reload.md:28-30`) | H8 measures ours |
| Bun `--hot` | bun.com/docs/runtime/watch-mode | reject | Bun-only, no boundaries, no rollback | — |
| elm-hot: keep old model, re-init, drop init Cmds | klazuka/elm-hot `resources/hmr.js:445-477` | adopt (validate before swap, not after) | our TUI is Elm-shaped with a plain-data Model | H3 |
| Elm debugger history replay | elm/compiler#1828 ⚠ | adapt | replay only the post-swap tail on revert | H3 |
| Erlang two versions, `code_change`, `make_permanent` | erlang.org/doc/system/code_loading, release_handling | adapt | old+new coexist = our drain; `make_permanent` = end of probation; `code_change` = `migrate` | H3, §3.6.2 |
| opencode plugin supervisor (debounced serialized activate, failed load keeps running revision) | opencode@01328b65e `core/src/plugin/supervisor.ts:231-272`, `plugin.ts:103-180` | reject (we already do it better) | closes changed plugins before loading new ones; maocode's kernel is make-before-break | — |
| DSH `dsh-hmr` loadCache eviction with backup; dshx content-addressed generations + contract check before mount | `@deepseek-ai/dsh-hmr@0.2.2-rc.2` README; dshfiles `tooling/dshx/.../host/generation.ts:139-207` | adapt the contract check | "a changed contract = restart required" maps to `modelVersion` without `migrate` → carry | H3 |
| dsh-client-hmr remount with fresh state | dshfiles `docs/plugin-reload.md:62-70` | reject | loses UI state; docklayout already keeps it | — |
| MCP `list_changed`, `MCP-Session-Id` | modelcontextprotocol.io spec 2025-11-25 server/tools, basic/transports | adopt | spec SHOULD; Claude Code honors it; others ⚠ → meta-tool fallback | H1 |

## 5. Chunks (disjoint files; each test fails first)

First four run in parallel; H5–H10 follow.

### H1 — MCP notifies every catalog change; sessions proven (executor 1)
Files: `plugins/mcp/src/server.ts`, `plugins/mcp/test/server.test.ts`, new `plugins/mcp/test/http-session.test.ts`.
1. In `sync`, count removed tools/resources; send one `tools/list_changed` when tools were removed or the surface moved
   and `addTool` did not already notify; one `resources/list_changed` on resource removal.
2. Fails first: in `server.test.ts` replace `nextNotification(...).pipe(Effect.timeoutOption('200 millis'))` after
   `kernel.reload(plugins)` with a strict `nextNotification(client, 'notifications/tools/list_changed')` → times out today.
   Add the same for a removed resource.
3. Guard (expected green today, says why in the test name): `http-session.test.ts` drives `makeHttpApp` in process
   (`HttpRouter`, no port), keeps the `Mcp-Session-Id`, `kernel.reload` adds a plugin, the same session lists and calls the
   new tool without re-initializing, and its GET stream receives `tools/list_changed`.
Proof: `pnpm exec vitest run plugins/mcp/test/server.test.ts plugins/mcp/test/http-session.test.ts`.

### H2 — TUI follows generations (executor 2)
Files: `packages/sdk/src/connection.ts`, `packages/sdk/src/client.ts`, `packages/sdk/src/local.ts`,
`apps/tui/src/kernel-connection.ts`, `apps/tui/src/app/model.ts`, `apps/tui/src/app/update.ts`,
`apps/tui/src/app/commands.ts`, new `apps/tui/test/generations.test.ts`.
1. Optional `generations` on `Connection`; filled by `kernelConnection` (`kernel.generations`), the SDK client (transport
   `client.generations`) and `localConnection`.
2. `Generations` subscription + `Generation` Msg per §3.2.1.
3. Fails first (harness in `apps/tui/test/harness.ts`): type "half a thought" in the composer, scroll the timeline, open the
   palette (no `demo.ping`); `kernel.reload` with a plugin exposing `demo.ping`; the next palette frame lists it, the
   composer row still reads "half a thought", the timeline scroll is unchanged. Second case: reload without the plugin →
   its row leaves the palette. Today the palette never re-reads `tools.list`.
Proof: `pnpm exec vitest run apps/tui/test/generations.test.ts apps/tui/test/flows.test.ts`.

### H3 — TUI code swap core: validate, swap, migrate/carry, probation, revert (executor 3)
Files: `apps/tui/src/runtime.ts`, new `apps/tui/src/hot/swap.ts`, new `apps/tui/src/hot/durable.ts` (durable-slice
Schema + carry), new `apps/tui/src/app/model-version.ts`, new `apps/tui/test/hot-swap.test.ts`. Reads `model.ts` types,
does not edit it (H2 owns it).
1. `TuiOptions.hot?: Stream<HotCandidate>`; loop reads `current.step`/`current.view`; swap between batches only.
2. Fails first (no `hot` option today), four cases, `TestClock` for probation, no sleeps:
   1. draft "hello wor", candidate whose `view` draws a "TUI v2" title → next frame shows it and the composer row still
      reads "hello wor", focus unchanged.
   2. candidate whose `view` throws → frame and model unchanged, banner names the error and "save again".
   3. candidate with `modelVersion + 1` and no `migrate` → draft and open thread carried, `Connect` re-issued.
   4. candidate whose `step` throws on the first key within probation → old modules back, that key applied by the old
      `step` (replay), banner "reverted".
Proof: `pnpm exec vitest run apps/tui/test/hot-swap.test.ts`, then `pnpm exec vitest related apps/tui/src/runtime.ts --run`.

### H4 — In-process `mao tui` / `mao repl` watch plugins and config (executor 4)
Files: `apps/cli/src/commands/tui.ts`, `apps/cli/src/commands/repl.ts`, new `apps/cli/src/long-lived.ts` (the shared
`{ pluginLoad: 'config' }` profile both pass to `withCliRuntime`), new `apps/cli/test/long-lived-reload.test.ts`,
`bench/perf-budgets-2026-11-25/results/rss.jsonl` (append before/after).
1. Fails first: boot `withCliRuntime` with the long-lived profile in a temp home, write a `.plugin.ts` into a source whose
   imports resolve (copy the fixture approach of `packages/plugin-host/test/fixtures.ts`; a plain temp home cannot resolve
   `@maocode/kernel`, §2.1), await the next `kernel.generations` element listing `greet.say`; then write `config.json`
   directly (another process's edit) and await the generation that applies it. Today the in-process runtime loads
   `once` and never watches: the await times out.
2. Measure (rule "measure first"): idle REPL `phys_footprint` and time to prompt, `--profile minimal repl`, 5 interleaved
   samples before/after with `uptime`; stop and report if idle grows > 3 MB.
Proof: `pnpm exec vitest run apps/cli/test/long-lived-reload.test.ts`.

### H5 — `mao server reload` make-before-break (after H4; executor 4)
Files: `apps/cli/src/shared-server/projects.ts`, its test. Boot the new entry first, swap the map, then `closeEntry` the
old one after its sessions drain. Fails first: an invoke issued during `reload` gets "does not host"/refused today; after,
it is served by the old or new entry, never refused; a broken config keeps the old entry serving with the hint.

### H6 — `mao tui --hot` module source (after H3, H4)
Files: new `apps/tui/src/hot/vite-source.ts`, new `apps/tui/src/hot/entry.ts`, `apps/cli/src/commands/tui.ts` (flag),
`apps/tui/test/bundle.system.test.ts` (assert no `vite` in the bundle). System test on a fixture mini-app root (never edits
repo sources): save a fixture `view` → a `HotCandidate` arrives.

### H7 — Plugin-contributed TUI screens (after H2)
Files: `packages/docklayout/src/contracts.ts` (`TuiScreen` Schema in `ui.contributions`), new
`apps/tui/src/app/screens/contributed.ts`, `apps/tui/src/app/screens/index.ts`, test. Fails first: a plugin contributing a
`TuiScreen` appears in the palette after `kernel.reload`, its rows render, an action runs its operation.

### H8 — Multi-file local plugins (measure first) — LANDED 2026-11-29 behind `plugins.imports: 'closure'`
Files: `packages/plugin-host/src/{closure,module-graph}.ts`, `plugin-host.ts`, `test/{closure,imports}.test.ts`,
`packages/runtime/src/config.ts` (the setting), `plugins/config/src/registry.ts` (its row). Measure
RSS over 60 reloads of today's `?v=` imports first; then watch every `.ts` in a source and hash each plugin's relative
import closure, loading it through one module per version (bundle per plugin or the H6 runner). Fails first: editing a
helper file a plugin imports changes what the plugin's operation answers.
Landed as the H6 runner rather than a bundle: Vite's module graph is the only thing here that can drop a module Node
cached, and the host invalidates it from the hash it computed itself, so no watcher timing decides when a version lands.
The version stamp and the module cache are keyed by the graph's hash, `files` in the history still holds the plugin
file's own content (what `restore` writes), and the two limits are in [31-deferred.md](../31-deferred.md).

### H9 — Built-in code HMR in dev (CANDIDATE, after H6; ask before starting) — §3.5.

### H10 — Swap latency bench (any time after H1–H3)
New `bench/perf-budgets-2026-11-25/hmr-surfaces.ts`: plugin save → MCP client receives `list_changed`; plugin save → TUI
palette frame lists the tool; TUI module save → frame (needs H6). Propose a plans/03 row "surface follows a generation
< 500 ms" with the numbers.

## 6. Traps

1. Effect's `addTool` sends one `list_changed` per added tool (`McpServer.ts:1293`): N tools → N notifications. Harmless;
   coalescing needs an Effect change, do not fork.
2. The progressive surface (`tools.surface`, default `auto`) may keep a new tool out of `tools/list` (reachable through
   `tools.search`). MCP tests use `flat` or `--expose`.
3. A plugin file under a plain `$MAOCODE_HOME/plugins` cannot import `@maocode/*` with the installed binary (§2.1).
4. Vite's runner disposes the old module before importing the new one: never let it own the swap.
5. Never hot-swap `runtime.ts`, the input decoders or the terminal enter/exit (the reloader and owners of live state).
6. A module-level timer or listener in a swapped TUI module leaks one per swap (dshfiles `host-reload.md:104`); keep
   effects in the runtime's scope, not module scope.
7. Measurements here ran at load 22–27: compare medians, not single runs.

## 7. Lead: docs and follow-ups

1. VISION.md line: "○ Hot reload on every surface keeps state: TUI, MCP, REPL, serve, daemon — missing: TUI follows
   generations, TUI code swap, MCP removal notice, in-process watch, make-before-break daemon reload."
2. plans/15-inspiration.md: the §4 rows. plans/31-deferred.md: §3.6.2 (plugin state handoff) and H9.
3. Separate issue (not HMR): §2.1, home plugin files cannot resolve `@maocode/kernel` with the installed binary.

## 8. Reproduce

Scripts (scratch, not versioned; copy into `bench/` with H10): `restart.mjs` spawns `mao mcp serve` (initialize →
`tools/list`), `mao serve --port 0` (→ `/health`) and `mao threads list --json`, 5 runs each, fresh `MAOCODE_HOME`;
`hot-mcp.mjs` drops `greet.plugin.ts` into `$MAOCODE_HOME/plugins` under a running `mao mcp serve --expose 'greet.*'`.
Results 2026-11-27 17:16 (load 22.6–27.1): mcp serve 1729 1778 1017 1197 1058 ms; serve 1464 1033 1196 935 935 ms;
threads list 1633 1178 637 508 488 ms.

## Lead decisions (2026-11-27)
1. The installed `mao` rejecting a plugin file in `$MAOCODE_HOME/plugins` ("Cannot find package '@maocode/kernel'") is a real bug: its own fix chunk, first, since it blocks "drop a plugin, MCP clients see it".
2. H4 (in-process `mao repl` watching plugins and config): accepted up to 3 MB idle; above that, stop and report.
