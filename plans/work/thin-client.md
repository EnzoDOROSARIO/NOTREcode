> Status (2026-11-27): **Landed with follow-ups**. A–G (slots, daemon, environment, attach and TUI, REPL, bench, trust): myvurqty, zwwtwrvs, swpupxrk, pymuyxom, pmsnpqpt, yqoplszm, psykkvtl, qlkuuvsv.

# Plan: thin-client — terminals attach to one shared daemon per home that hosts one runtime per project

Base `main@origin` ≥ `db6bbc0f`. Status: **MUST** (user decision 2026-11-26; plans/03 text in §9). Built by Flash executors in
`node tooling/agent-workspace/main.ts <name>` workspaces. Read AGENTS.md + PRINCIPLES.md. `node --run <script>`, never
`pnpm run`. Default test timeout 2 s: every test that spawns a process sets its own timeout with a `// reason` comment.

## 1. Goal and evidence (Apple M4 24 GB, Node 24.11.1, `phys_footprint` via `footprint -p`)

User decisions: the shared kernel is a MUST; closing a terminal stops its turn (`/detach` keeps it); "one server per
project" is too limiting — one **daemon per `MAOCODE_HOME`** hosts **one runtime per project in the same process**:
projects attach lazily, idle ones unload, config/trust/plugin changes apply live, a client can act on any hosted project.

| Measured | Result |
|---|---|
| In-process REPL (bundled, plans/03) | 73–74 MB per terminal |
| Thin client, bundled, connected (01:45, load 45–61) | Node 29 MB, Bun 22–24 MB; estimated thin REPL incl. dispatch 30–35 MB |
| `mao serve` idle / 10 concurrent turns (mem-compare §1) | 77–79 MB / 119 MB (≈2–3.5 MB per extra turn) |
| **Extra project runtime in the same process** (11:22, load 23, sources, full CLI profile, `pluginLoad: 'watch'`, 334 ops each) | heapUsed after 2×`gc()`: 88→90→92→94→96→97 MB for 1→6 projects (**+1.8 MB/project**); footprint 160→161→164→166 MB for 3→6 (**+2 MB/project**) |
| Boot of project runtime n≥2 in that process | 112–671 ms (first: 1.7–2.2 s cold, sources) |
| Extra project as a second process | +73 MB bundled, +160–185 MB from sources |

Probe: `<scratch>/probe/multi.ts` builds `cliRuntimeLayer({ project, pluginLoad: 'watch' })` from `apps/cli/src/profile.ts`
with `Layer.buildWithScope` once per project dir under one `MAOCODE_HOME`, run as `node --expose-gc --max-semi-space-size=1
multi.ts <projA> … <projF>`, footprint sampled 10 s after each boot. A project runtime is ~35× cheaper in-process than
as a process: code, Effect and contracts are shared, per-runtime state (kernel, plan cache, SQLite connection, watchers) is
small. Caveat: idle, untrusted projects, no MCP servers; turns add ≈3 MB each as above.

No blocker found for N runtimes in one process (checked on main):
1. Per-runtime state is keyed per runtime, not per process: run leases (`driverLocks` WeakMap keyed by `SqlClient`,
   `plugins/runs/src/runs-plugin.ts:180-197`; each runtime opens its own `SqlClient`, so each has its own lease owner),
   question waiters, drafts/inbox/members buses (WeakMaps keyed by `SqlClient`), MCP approval issuers (keyed by kernel).
2. Native plugins never share module state across runtimes: `importCount` is module-level
   (`packages/plugin-host/src/plugin-host.ts:138,333`), so every host import gets a unique `?v=<hash>&n=<count>` URL.
3. No `process.chdir`, `process.env[...] =` or `globalThis.x =` writes in `plugins/*/src`, `packages/*/src`, `apps/cli/src`.
4. Project config, trust and plugin sources are per runtime (`packages/runtime/src/profiles.ts:284-304`); config edits
   already apply live through generations (`store.changes` → `liveConfig.apply`, L733-748); a trust grant made through
   that runtime's `trust.*` applies live (`applyTrust`, L507-539).
5. `makeTransportApp` (`packages/transport/src/server.ts:579`) is path-agnostic: a router can hand each request to the
   right project's app.

Pre-existing gaps the daemon makes more visible (fixed in chunk G or kept OPEN):
1. `trust.json` changed by another process (a one-shot `mao trust`) is not seen by a running runtime: `reactionOf` only
   fires for that runtime's own `trust.grant|revoke` (`packages/runtime/src/trust.ts:459,477`). Same bug in `mao serve` today.
2. `runs.recover` resumes every stranded run of the home, whatever its project (`runs-plugin.ts:1004-1006`; `runs` has no
   project column, `threads.project` exists). Two processes do this today too. OPEN (§8.1).
3. The seven `restart` settings (`packages/runtime-contracts/src/settings.ts:26-96`) are runtime-scoped: in the daemon,
   "restart" becomes "reload that project runtime" (§2.4), never a daemon restart.

## 2. Design (decisions the executors implement; do not redesign)

1. **Setting** `cli.sharedServer: 'off' | 'attach' | 'auto'`, **default `auto`**; `cli.sharedServerIdleMinutes` (daemon, 5),
   `cli.sharedServerProjectIdleMinutes` (project unload, 10), `cli.sharedServerMaxProjects` (16). Env
   `MAOCODE_SHARED_SERVER=off|attach|auto` wins (invalid value → ignored). Never used with `--safe`, `--profile`,
   `MAOCODE_LKG_ID`, `mao -p`, one-shot commands, or non-terminal stdio; read without importing `@maocode/runtime`.
   Why `auto`: (a) the user made it a MUST; (b) with one daemon per home the break-even counts terminals across all
   projects: 1 terminal 79+33 = 112 vs 73 MB (+39), 2: 148 vs 146, 3: 184 vs 219, 5: 256 vs 365, 10: 446 vs 730; a
   second project adds ~2 MB, not 73; (c) MCP servers, the plugin host and its watchers, and boot recovery run once per
   project instead of once per terminal; (d) the backlash Codex got came from a persistent, self-updating daemon with
   leaked env (§3), which every rule below prevents: no service is installed, the daemon exits 5 idle minutes after the
   last terminal, any failure runs in-process with a hint, `off` restores today's behavior. "Mandatory local services: 0"
   holds: the daemon is on-demand and optional.
2. **Slot** = `<home>/servers/<buildKey>-<envKey>/` (0700). `buildKey` = `MAO_BUILD_ID` (`<builtAtMs base36>-<8 hex>`,
   rolldown/bun `define`), else `source-<16 hex sha256(checkout root)>`. `envKey` = first 16 hex of HMAC-SHA256 keyed by
   `<home>/servers/key` (32 random bytes, 0600, created once) over sorted `name=value\n` of `MAOCODE_*` (secrets,
   scripted model). A shell with other secrets gets **its own daemon** instead of borrowing another's (Codex #60332); the
   HMAC key stops offline guessing of low-entropy secrets from directory names. Files: `server.lock` (wx, `{pid}`),
   `start.lock`, `token` (0600, 32 bytes hex), `server.json` (0600, tmp+rename, written last = readiness),
   `server.log` (truncate at 1 MiB), `draining`. `server.json` = `{ schema: 2, pid, url, build, builtAt, envKey, startedAt }`.
3. **Router**: one loopback listener `127.0.0.1:0` (`makeNodeHttpServer`, `websocket: { clientTracking: false }` as in
   `packages/transport/src/node-server.ts`). Every request carries `project=<absolute path, URL-encoded>` in the query
   (WebSocket URL and `POST /invoke/<id>`). Missing → 400 `{ error, hint: 'connect with ?project=<path>' }`. The router
   canonicalizes (`fs.realPath`, must be a directory), then `ProjectRuntimes.acquire(path)` and delegates to that project's
   cached `makeTransportApp`. One slot token for every project, authenticated by `layerStaticTokens` →
   `{ participant: runtime.config.participant, scope: { project } }`. Exposure: every operation except `runs.recover`,
   `runs.drive`, `runs.body`. Over the cap → 503 + hint `unload one with \`mao server unload <path>\` or raise
   cli.sharedServerMaxProjects`; the client then runs in-process.
4. **`ProjectRuntimes`** (daemon service): `Map<canonical path, Entry>`; `Entry = { scope, kernel, runtime, app,
   lastUsedAt, connections }`. `acquire` is single-flight per path (a `Deferred` per in-flight boot) and builds
   `cliRuntimeLayer({ project, pluginLoad: 'config', mode: 'local' })` with `Layer.buildWithScope` into a child `Scope`
   (exactly the probe). Isolation: own kernel, generations, plugin host, trust state, SQLite connection; shared code and
   home DB. `release` on connection close. Unload ticker (5 s): entry with `connections = 0`, no bound sessions,
   `runs.driving` empty, idle ≥ project idle minutes → `Scope.close`. `reload(path)` = wait until idle (or `--now`
   after confirm), close, rebuild: used by `mao server reload [<path>]` and automatically when `runtime.info.pendingRestart`
   is non-empty and the project goes idle. Config edits (installation or project), profile switches and plugin files
   apply live through each runtime's existing generations; nothing here restarts the process.
5. **Daemon env** = allowlist from the starter: `HOME USER LOGNAME SHELL PATH TMPDIR LANG LC_ALL LC_CTYPE TZ` + every
   `MAOCODE_*`. Never the starter's full env (Codex #53547, #59381).
6. **Session** = subscription `server.session { cwd, project, env, client: { pid, build } }` held open for the client's
   lifetime; emits `Attached { sessionId }`, later `Draining`. Finalizer (connection gone, after `detachGraceMs` 10 s)
   closes the session and **interrupts runs it started unless it called `server.detach`**. `server.bind { sessionId,
   thread, runId? }` maps thread → session env; lives while the session lives or a run on that thread is active. Env stays
   in memory, never in SQLite or logs.
7. **Per-thread env for tools**: query op `shell.environment` (`{}` → `{ env }`) in tools-core; default impl = `Host.env`;
   the daemon's impl (`strength: 'normal'`) returns the env bound to `CurrentInvocation.scope.thread`, else the
   **project env** = the allowlist subset (§2.5 names) of the session that booted the project, never its full env.
   `shell.run` and agent-runtimes' CLI spawns read it per call (secret stripping unchanged). MCP/LSP/process spawns
   stay on `Host.env` (daemon allowlist): plans/17 row.
8. **Idle exit**: daemon exits when no project is loaded and no session is open for `idleMinutes`, or the slot dir or home
   is gone, or `server.lock` names another pid. `runs.driving` (new query, per runtime) → `{ runIds }` with a live lease
   owned by that runtime.
9. **Versions**: attach only to the same `buildKey`-`envKey`. Another build in `<home>/servers/*-<envKey>` that is older
   (or `source-*` with my checkout key) gets `server.drain` (no new sessions, write `draining`, exit when idle with idle
   time 0); a newer one → in-process + hint `a newer maocode owns the shared server; run that version or \`mao server
   stop\``. `mao upgrade` never stops daemons; no daemon ever updates itself.
10. **Start race**: `start.lock` with `wx`; loser waits for `server.json` (50 ms poll, 15 s deadline, the
    `plugins/processes/src/supervisor/client.ts` `waitForAnswer` pattern). Stale `start.lock` (dead pid or > 30 s) removed
    once. `server.lock` claimed like `claimLock` (`plugins/processes/src/supervisor/daemon.ts:125`); lost → exit 0. Spawn:
    `ChildProcess.make(cli, [...args, 'server', 'run'], { cwd: home, env: allowlist, extendEnv: false, detached: true,
    stdin/stdout/stderr: 'ignore' })`, `unref`; `cli` resolved like `cliCommand` (`apps/cli/src/context-env.ts:14`).
11. **Acting on another project**: a client opens one connection per project it touches. The thin REPL gains
    `/project <path>` (switch the session's project; `/project` lists hosted ones) and opens a thread of another
    project on that project's connection (`threads.get` → `thread.project`). `mao server status` lists every hosted
    project with sessions, driving runs, generation and pending restart. `--remote` / `mao tui --url` discovery uses the
    live daemon for the cwd's project (never starts one).

## 3. Codex daemon pitfalls → rule

| Codex report | Rule here |
|---|---|
| Daemon on by default, persists, self-updates, 374 MB package copy ([#48195 via dev.to](https://dev.to/akaranjkar08/codex-cli-daemon-what-it-does-and-how-to-turn-it-off-kk)) | runs the same binary; idle exit 5 min; never self-updates; `off` setting; status/stop/log |
| First session's env leaks to all ([#53547](https://github.com/openai/codex/issues/53547), per-terminal vars [#60332](https://github.com/openai/codex/issues/60332)) | allowlist daemon env; env per session bound per thread; project env = allowlist subset |
| Stale env → missing API key ([#60332](https://github.com/openai/codex/issues/60332)) | `envKey` in the slot: other secrets → other daemon |
| Old daemon survives upgrade ([#34721](https://github.com/openai/codex/issues/34721), [#49418](https://github.com/openai/codex/issues/49418)) | `buildKey` slot; older build drains, never killed mid-turn |
| Stale record breaks start ([#48043](https://github.com/openai/codex/issues/48043)) | pid liveness + `server.info` connect check, dead slot removed; any failure → in-process |
| Clients must pass env flags ([#3064](https://github.com/openai/codex/issues/3064)) | env travels in `server.session`, no flag |

## 4. Chunks (A first; then B ∥ C ∥ G; then D; then E; F last)

| Chunk | Executor | Files (new unless noted) |
|---|---|---|
| A slots & settings | flash-1 | `packages/runtime-contracts/src/cli-settings.ts`, its `package.json` (export), `packages/runtime/src/config.ts` (edit `cli:` L211), `packages/runtime-contracts/src/settings.ts` (edit), `apps/cli/src/shared-server/{slot,environment,setting,build-id}.ts`, `apps/cli/build.ts` (edit), `apps/cli/test/shared-server-slot.test.ts` |
| B daemon & projects | flash-2 | `apps/cli/src/shared-server/{daemon,projects,router,sessions,server-plugin}.ts`, `apps/cli/src/cli.ts` (edit: hidden `server run`), `apps/cli/src/command-table.ts` (edit), `plugins/runs/src/{contracts,runs-plugin,journal}.ts` (edit), `plugins/runs/test/driving.test.ts`, `apps/cli/test/shared-server-daemon.system.test.ts` |
| C per-thread env | flash-3 | `plugins/tools-core/src/{contracts,shell,plugin}.ts` (edit), `plugins/agent-runtimes/src/process.ts` (edit), `apps/cli/src/shared-server/environment-plugin.ts`, `plugins/tools-core/test/shell-environment.test.ts` |
| G trust file watch | flash-4 | `packages/runtime/src/profiles.ts` (edit, boot block), `packages/runtime/test/trust-file-watch.test.ts` |
| D attach & lifecycle | flash-2 after B | `apps/cli/src/shared-server/{attach,commands,thin-tui}.ts`, `apps/cli/src/cli.ts` (edit), `apps/cli/src/command-table.ts` (edit), `apps/cli/test/shared-server-attach.system.test.ts` |
| E thin REPL | flash-1 after D | `apps/cli/src/repl-loop.ts`, `apps/cli/src/commands/repl.ts` (edit), `apps/cli/src/turn.ts` (edit), `apps/cli/src/shared-server/thin-repl.ts`, `apps/cli/test/{thin-repl.system,thin-import-graph}.test.ts` |
| F docs & bench | lead | `apps/cli/README.md`, `docs/reference/*` (regenerate), `bench/memory` scenarios `thin.repl.idle` + `daemon.projects.n`, plans/03 §9, plans/17 rows |

### Chunk A — slots, settings, build id (pure; no processes)

A1 test first `apps/cli/test/shared-server-slot.test.ts` (`@effect/vitest`, `it.effect`, `NodeServices.layer`, scratch dir):
1. `daemonEnvironment({ PATH:'p', FOO:'x', MAOCODE_SECRET_A:'s', LC_ALL:'C', TERM_SESSION_ID:'t' })` → exactly
`{ PATH, MAOCODE_SECRET_A, LC_ALL }`. 2. `envKey({ key, env })` is 16 hex, ignores `PATH` and order, changes when a
`MAOCODE_*` value changes, differs for another `key`. 3. `homeKey(home)` creates `<home>/servers/key` (32 bytes, mode
`0o600`) once; a second call returns the same bytes. 4. `decodeServerFile` rejects JSON without `pid` and `schema: 1`.
5. `sharedServerMode`: env `attach` + file `auto` → `attach`; nothing → `auto`; env `bogus` + file `off` → `off`.
6. `slotPaths({ home, build: 'b1', envKey: 'e1' })` → `<home>/servers/b1-e1/server.json`, `token`, `server.lock`, …
7. `claimStartLock` twice → `owned` then `busy`; lock naming pid `999999` → `owned`.
Before: `pnpm exec vitest run apps/cli/test/shared-server-slot.test.ts` → FAIL (module missing). After A2–A5 → 7 passed.

A2 `cli-settings.ts`: `CliFileSettings = Schema.Struct({ defaultInterface: optionalKey(Literals(['repl','tui'])),
sharedServer: optionalKey(Literals(['off','attach','auto'])), sharedServerIdleMinutes, sharedServerProjectIdleMinutes:
optionalKey(Int.check(isBetween({ minimum: 1, maximum: 1440 }))), sharedServerMaxProjects: optionalKey(Int.check(isBetween({
minimum: 1, maximum: 256 }))) })`, JSDoc per field (what, default). Export `"./cli-settings"`. `config.ts:211`:
`cli: Schema.optionalKey(CliFileSettings)`. `settings.ts`: `'cli.sharedServer': live`, the other three
`{ apply: 'restart', restart: { reason: 'the shared server read it when it started', hint: 'Run `mao server restart`.' } }`.
A3 `setting.ts`: `sharedServerMode({ env, file })` pure + `readSharedServerSetting` (reads `<home>/config.json`,
`Schema.fromJsonString` of `Schema.Struct({ cli: optionalKey(CliFileSettings) })`, failure → `auto`; home =
`MAOCODE_HOME` else `$HOME/.maocode`, as `runtimePaths`).
A4 `slot.ts`: `slotPaths`, `ServerFile` (schema 2) + `decodeServerFile`, `claimStartLock`, `writeAtomic` (tmp+rename,
0o600), `listSlots({ home, envKey })` (decoded `server.json` of each `*-<envKey>` dir; skip undecodable), `homeKey`.
`environment.ts`: `allowedNames`, `daemonEnvironment`, `envKey` (HMAC via `effect/crypto`, see `apps/cli/src/runtime.ts:20`).
A5 `build-id.ts` + `apps/cli/build.ts` `define: { MAO_BUILD_ID }` for rolldown and bun (`builtAtOf(id)`; `source-*` →
`undefined`). Check: `node apps/cli/build.ts --out-dir /tmp/thin-a --no-binaries && grep -c "<id prefix>" /tmp/thin-a/mao.mjs /tmp/thin-a/chunks/*.mjs` ≥ 1.
A6 `node --run typecheck`; `node --run docs:check` (regenerate with `node --run docs:build` if it fails).

### Chunk B — daemon, project registry, router (`mao server run`, hidden)

B1 test first `plugins/runs/test/driving.test.ts`: a run blocked on a `Deferred` in its step (reuse a blocking fixture
from `plugins/runs/test/*`) → `runs.driving` lists it; release, await settle → empty. Before: FAIL (op missing).
B2 `journal.ts` `drivenBy({ owner, at })` (`SELECT run_id FROM runs WHERE owner = ? AND lease_until > ?`); `contracts.ts`
`runsDriving` (query, `'Runs this runtime drives right now (holds a live lease on).'`, `{}` → `{ runIds }`, `RunError`),
in the operations list, not in `clientOperations`; impl in `runs-plugin.ts` with `driversOf(sql).owner`.
B3 `sessions.ts` `SessionRegistry` (`Context.Service`): `open({ cwd, project, env, client })`, `close`, `bind`, `envFor(thread)`,
`projectEnv(project)` (allowlist subset of the first session for that project), `count(project?)`, `startedRuns`, `detach`.
Pure `Ref`/`HashMap`.
B4 `projects.ts` `ProjectRuntimes` (§2.4): `acquire`, `release`, `list` (`{ project, connections, sessions, driving,
generation, pendingRestart, lastUsedAt }`), `reload`, `unload`, `unloadIdle` (called by the ticker). Boot:
`Effect.provide(cliRuntimeLayer(...))` as `apps/cli/src/runtime.ts` `withCliRuntime` does, but `Layer.buildWithScope`
into `Scope.fork(daemonScope)`, then `Effect.ignore(runtime.recovery)` before serving. Per project, the transport app =
`makeTransportApp({ expose, health: false })` provided with that kernel + `layerStaticTokens`.
B5 `router.ts` (§2.3): `HttpServerRequest` → `project` query → 400 / 503 / delegate. `server-plugin.ts`
(`definePlugin({ id: 'shared-server' })`, contributed to every project runtime through `plugins:`): `server.session`,
`server.bind`, `server.detach`, `server.drain`, `server.reload { project, now? }` (destructive with `now: true`: explicit
field, no default), `server.unload { project }`, `server.info` (`{ pid, build, sessions, projects: list(), draining }`).
Write-op descriptions say they run only when the user asked. Session end → `agent.interrupt { runId }` per started run.
B6 `daemon.ts` `runDaemon({ slot })`: claim `server.lock`, token, router listener, write `server.json`, ticker
(`Schedule.spaced('5 seconds')`; `MAOCODE_SHARED_SERVER_IDLE_MS` / `_PROJECT_IDLE_MS` / `_GRACE_MS` env overrides for tests),
`Effect.raceFirst(ticker, whenStopped)`; finalizer removes `server.json`, `token`, `server.lock`, empty slot dir.
B7 `cli.ts` `server` group, hidden `run` (`command-table.ts` `hidden: true`) → `import('./shared-server/daemon.ts')`.
B8 `apps/cli/test/shared-server-daemon.system.test.ts` (`it.live`, 45 s, reason: spawns the CLI; `startCli` from
`apps/cli/test/harness.ts`, scratch home, projects `pa`, `pb`, env `MAOCODE_SHARED_SERVER_IDLE_MS=1500`,
`MAOCODE_SHARED_SERVER_PROJECT_IDLE_MS=800`, `MAOCODE_SHARED_SERVER_GRACE_MS=200`; one daemon shared by cases 1–4):
1. `server.json` appears (poll `fs.exists`, 50 ms, 10 s cap), mode 0o600. 2. connect `?project=pa` and `?project=pb`
(`@maocode/transport/client` + token) → `runtime.info.project` = each path; `server.info.projects` has 2 entries.
3. isolation: `trust.grant { project: pa, confirm: true }` on pa → pa `runtime.info.trust.status = 'trusted'`, pb still
`'untrusted'`; write `pa/.maocode/config.json` `{ "approvals": { "mode": "full-auto" } }` → pa `runtime.info.approvals`
becomes `full-auto` (poll `runtime.info`, `Schedule.spaced('50 millis')`, 5 s cap), pb unchanged. 4. close pb's connection → within 3 s `server.info.projects`
lacks pb, pa stays. 5. no `?project` → HTTP 400. 6. second daemon in the same slot → exits 0 within 5 s. 7. close all →
daemon exits (await `exitCode`). 8. separate daemon, `fs.remove(home)` → exits.

### Chunk C — per-thread environment (`shell.environment`)

C1 test first `plugins/tools-core/test/shell-environment.test.ts`: kernel with `toolsCorePlugin` + fixture
`contribute(shellEnvironment).impl({ name: 'fixture', strength: 'normal', run: () => Effect.succeed({ env: { PATH: <real
PATH>, MAO_PROBE: 'thread-a', MAO_TOKEN: 'x' } }) })`; `shell.run { command: 'printf %s "$MAO_PROBE:$MAO_TOKEN"' }` →
`thread-a:` (token stripped); without fixture → `:`. Before: FAIL (op missing).
C2 `contracts.ts` `shellEnvironment` (query; description: 'The environment shell commands start from (before secrets are
removed): this process\'s, or the attached terminal\'s for the current thread.'), add to `toolOperations`; `plugin.ts`
default impl `process-environment` (`strength: 'default'`) from `Host.env`; `shell.ts:141`: per-call
`withoutSecrets(options.shell?.environment ?? (yield* kernel.invoke(shellEnvironment, {})).env)`, override first.
C3 `plugins/agent-runtimes/src/process.ts:53`: `env` from `shellEnvironment` when the kernel has it, `extendEnv: false`;
else unchanged. Extend its env test if one exists (`ast-outline grep env plugins/agent-runtimes/test`), else plans/17 row.
C4 `environment-plugin.ts`: impl `session-environment` (`strength: 'normal'`): `envFor(scope.thread)` →
`projectEnv(project)` → `previous`. Its case lives in B8's file (bound env reaches `shell.run`).

### Chunk G — runtimes see trust changes made by other processes

G1 test first `packages/runtime/test/trust-file-watch.test.ts` (`it.live`, 5 s, reason: real file watch): boot `local({ project,
watchConfig: true })` on a scratch home with an untrusted project holding `.maocode/config.json` `{ "approvals": { "mode":
"full-auto" } }`; from a **second** `makeProjectTrust({ home })` instance (= another process) call `grant`; wait on
`LiveConfig.applied` (5 s cap) → `runtime.info.trust.status === 'trusted'` and `approvals === 'full-auto'`. Before: FAIL (timeout).
G2 `profiles.ts` boot block, after `trust.setReaction(...)` (L539): when `watchConfig && paths.project !== null`, fork
`fs.watch(paths.home)` filtered to `trust.json`, debounced 50 ms: re-read `trust.status(paths.project)`; if its status differs
from `trustReport`'s, `applyTrust({ report, previous }, { reapply: true })`. Errors → `Effect.logWarning` with a hint.

### Chunk D — attach, start on demand, `mao server` commands, thin TUI

D1 `attach.ts` `sharedServer({ project, mode })` → `Option<{ url, token, slot }>` (url already carries `?project=`):
`off` → none; list slots of my `envKey`; drop dead pids (remove dir); same build, no `draining` → `server.info` (2 s) → some;
else §2.9. `attach` stops here. `auto`: `claimStartLock` → spawn (§2.10) → wait → some. Failure → stderr `warning: shared
server unavailable (<reason>); running in-process. hint: see <slot>/server.log or set cli.sharedServer off`, none.
D2 `commands.ts`: `mao server status [--json]` (daemons of this home: pid, build, uptime, draining, and per project
sessions/driving/generation/pendingRestart), `mao server stop [--now] [--yes]` (drain; `--now` interrupts turns: asks unless
`--yes`), `mao server restart` (drain + start from this shell), `mao server reload [<path>] [--now] [--yes]`,
`mao server unload <path>`. Register in `cli.ts` + `command-table.ts` (`repl: false`).
D3 `thin-tui.ts`: `tui` handler and bare-`mao` `defaultInterface === 'tui'` branch, `url` unset and `sharedServer` some →
`sdk.connect(url, { token })`, open `server.session` (scoped fork), `runTui({ connection: client.effect, … })`. No import of
`../runtime.ts` or `@maocode/runtime`.
D4 `apps/cli/test/shared-server-attach.system.test.ts` (60 s, reason: daemon + clients; `MAOCODE_SHARED_SERVER=auto`):
two concurrent `sharedServer()` for **two different projects** (`Effect.all`, concurrency 2) → one daemon pid, both some;
other `MAOCODE_SECRET_X` → a second slot/pid (assert 2 dirs); fake older `server.json` (builtAt 1, pid of an idle `node -e` you
spawned) → gets `drain` (assert `draining`; kill only that pid); `mao server status --json` lists both projects;
`mao server stop --yes` → both daemons exit.

### Chunk E — thin REPL

E1 `turn.ts`: `export type ReplCalls = Pick<KernelShape, 'invoke' | 'stream' | 'invokeEncoded' | 'streamEncoded'>`; replace
the `KernelShape` params (anchor: every `kernel: KernelShape` in `turn.ts`). Typecheck clean without caller edits.
E2 move `runRepl`'s loop body (`commands/repl.ts`) into `repl-loop.ts` `replLoop({ calls, home, project, options,
slashFallback, onTurnStarted, onProjectSwitch })`; `repl.ts` keeps in-process wiring. `runtimeInfo` by id through
`invokeEncoded` (no `@maocode/runtime` import). Record `pnpm exec vitest run apps/cli/test/repl.test.ts` count before E1; same after.
E3 `thin-repl.ts`: calls over `connect` (transport client) per project; after every `agent.run` → `server.bind { sessionId,
thread, runId }`; on thread open/create → `bind`. `/project <path>` reopens `server.session` on that project's connection
and rebinds; `/project` prints `server.info.projects`. Opening a thread whose `project` differs switches first. Slash
fallback: generated commands via `callGenerated` with `{ _tag: 'Remote', url, token }` (extend `CallTarget`); hand-written
ones print `/<cmd> is not available on the shared server; run \`mao <cmd>\` in a shell`. `/detach`: `server.detach`, leave,
print `mao runs watch <id>`.
E4 `cli.ts` repl + bare-`mao`: resolve `sharedServer` first (A3, no runtime import); some → `thin-repl.ts`.
E5 `thin-import-graph.test.ts`: rolldown-bundle `thin-repl.ts` and `thin-tui.ts` to a temp dir; no module id contains
`packages/runtime/src/profiles.ts`, `plugins/agent-loop/src/plugin`, `plugins/models/src`; each < 450 KiB. Before E2: FAIL.
E6 `thin-repl.system.test.ts` (60 s): scripted model (`MAOCODE_SCRIPTED_MODEL`, see `apps/cli/test/scripted.test.ts`); REPL 1 in
`pa`, REPL 2 in `pb` (piped stdin) → one daemon; each gets its scripted reply; `!printf %s "$MAO_PROBE"` → `one` / `two`
from each REPL's own env; REPL 2 `/project <pa>` then `/project` lists both; closing REPL 1's stdin mid-turn → its run ends
`cancelled` (`runs.get`). Report (not assert) `footprint -p` of a thin REPL at +20 s and of the daemon with 2 projects.

## 5. Do NOT touch
Other session: `apps/web/**`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`,
`.agents/skills/real-model-ui-qa`. Lead: `plans/**`, `COMPARISON.md`. Owned elsewhere (rebase, do not edit):
`apps/cli/src/main.ts`, `apps/cli/src/lkg/**`, `apps/cli/src/exposed/manifest.ts`, `apps/cli/src/profile.ts`,
`packages/runtime/src/builtins.ts`, `packages/kernel/**`, `packages/transport/**`, `packages/plugin-host/**`,
`plugins/runs/src/run-kind.ts`, `plugins/processes/**`. Re-check `.tmp/plans/*.md` for newer owners of
`apps/cli/src/commands/repl.ts` (mcp-heap), `plugins/runs/src/contracts.ts` (runs-steps), `packages/runtime/src/profiles.ts`
(share) before starting B, E, G.

## 6. Done criteria
1. `pnpm exec vitest run apps/cli/test/shared-server-slot.test.ts plugins/runs/test/driving.test.ts plugins/tools-core/test/shell-environment.test.ts packages/runtime/test/trust-file-watch.test.ts apps/cli/test/thin-import-graph.test.ts` → 0 failed.
2. `pnpm exec vitest run apps/cli/test/shared-server-daemon.system.test.ts apps/cli/test/shared-server-attach.system.test.ts apps/cli/test/thin-repl.system.test.ts` → 0 failed (alone; under load rerun alone once).
3. `pnpm exec vitest run apps/cli/test/repl.test.ts apps/cli/test/tui.test.ts plugins/tools-core/test packages/runtime/test` → base pass counts.
4. One-shots never start it: `MAOCODE_HOME=<scratch> node apps/cli/src/main.ts threads list` → no `<home>/servers/*-*` dir.
5. `MAOCODE_SHARED_SERVER=off` REPL → in-process (`runtime.info` pid = REPL pid).
6. `pgrep -f "server run"` after the suites → none started by these tests (before/after diff; kill only your pids).
7. `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run docs:check` → clean.

## 7. Traps
1. `node --run`, args after `--`. `jj describe -m`. Never `pkill -f`: other agents run `mao serve` and supervisors.
2. Detached spawns outlive the test: keep the daemon pid, kill it in a finalizer (`Host.signalGroup`).
3. Node's global WebSocket cannot dial unix sockets: loopback + token is deliberate.
4. Secrets come only from env (`packages/runtime-contracts/src/secrets.ts:23`); `envKey` is what keeps them per daemon.
5. Boot recovery respects live leases (`respectLease`); a daemon and an in-process REPL coexist. It also recovers other
   projects' runs (§1 gap 2): do not "fix" it in these chunks.
6. Two builds on one home DB = the forward-migration risk two `mao` versions already have (`warnWhenDataIsNewer`).
7. footprint: median of a window, never one sample; the first major GC drops 30–70 MB on a fresh kernel.
8. `cli.ts` is 2k lines: anchor on `const tui = Command.make(` and `const rootHandler =`, not line numbers.
9. `ProjectRuntimes.acquire` from two connections at once must boot once (single-flight); B8 case 2 opens both in parallel.
10. A project path from a client is untrusted input: canonicalize, require a directory, cap the count; never boot for a file.

## 8. Open (plans/17 rows when built)
1. `runs.recover` per project (needs a project on runs or a join to `threads.project`); until then a crash-stranded run may
   resume under the first project runtime that boots. 2. Unix socket transport (no token on disk). 3. The other 22
   `Host.env` consumers (MCP, LSP, processes) under per-session env. 4. Thin `mao -p`. 5. Windows. 6. Triggers/relay
   supervision inside the daemon (server-profile features; the daemon boots `local`).

## 9. plans/03 text change (lead lands; replaces the whole `**Shared kernel for terminal sessions (\`CANDIDATE\` …` paragraph)

**Shared kernel for terminal sessions (`MUST` 2026-11-26, user decision; plan `.tmp/plans/thin-client.md`).** `mao` and
`mao tui` attach as thin clients to one loopback, token-authenticated daemon per installation (`MAOCODE_HOME`), build and
secret set, which hosts one runtime per project in the same process: a project boots on first attach (0.1–0.7 s), unloads
after 10 idle minutes, keeps its own kernel, generations, trust and plugin host, and applies config, trust and plugin
changes live; a `restart` setting reloads that project's runtime, never the daemon. One client can open and act on any
project the daemon hosts. Default `cli.sharedServer: auto` (`attach` joins without starting, `off` stays in-process);
one-shot commands, `mao -p`, `--safe` and non-terminal stdio always run in-process. The daemon starts on demand under a
race-safe lock and exits 5 idle minutes after the last terminal or when its home is gone, so "Mandatory local services: 0"
still holds. Closing a terminal stops the turn it started; `/detach` keeps it running. Measured 2026-11-26 (Apple M4,
Node 24.11.1, `phys_footprint`): a connected thin client idles at 29 MB on Node and 22–24 MB on Bun; the daemon idles at
77–79 MB and runs 10 concurrent turns in 119 MB; each extra project runtime in the daemon adds ~2 MB (heap +1.8 MB, 6
projects), against 73–74 MB for an in-process REPL. One terminal costs ~39 MB more than today; two break even; from three
terminals, across any projects, it saves memory (3: ~184 vs 219 MB, 10: ~446 vs 730 MB), and MCP servers, plugin hosts
and recovery run once per project instead of once per terminal. Designed against the Codex daemon complaints: no
installed or self-updating service, an allowlisted daemon environment, each terminal's environment used per thread for
tools (`shell.environment`), a different `MAOCODE_*` secret set gets its own daemon, a new build drains the old one instead
of killing its turns, `mao server status | stop | restart | reload | unload`, and any failure falls back to in-process with
a hint. A unix-socket transport and per-project run recovery stay `OPEN`.

## Lead decisions 2026-11-26 11:30

1. Per-project run recovery is its own chunk H, done now (after B): a run records its project, and `runs.recover` in a project runtime resumes only that project's runs; runs from before the column (null) resume only in the runtime whose project matches their thread's project, else stay parked with a hint. Failing-first test: a stranded run of project B is not resumed by project A's runtime.
2. Threads with no terminal bound keep the allowlist only. MCP/LSP servers started for a terminal's thread use that terminal's environment; nothing borrows another terminal's full environment.
3. `auto` starts the daemon from the first terminal (the user's MUST). The +39 MB for a single terminal is accepted and recorded in plans/03 with the numbers.

## What opencode v2 does (read 2026-11-26)

Source `~/.references/opencode` @ `01328b65e` (v2.4.1); paths below are relative to it. They run two daemons: a background HTTP
service (one per home+channel, all projects as lazily-booted `Location`s in one process) and a Rust PTY daemon owned by a server.

| Topic | opencode v2 | ours (§) | adopt? |
|---|---|---|---|
| Discovery file | `$XDG_STATE_HOME/opencode/service.json` (per channel), `{id,version,url,pid,password}`, tmp+rename 0600 (`packages/cli/src/services/service-registration.ts:24-46`) | `servers/<build>-<envKey>/server.json`, same shape (§2.2) | shape yes; add their `id` so a finalizer can prove the file is still ours |
| Readiness | the file is not readiness: every client probes `GET /api/info` and gets `ready / waiting / failed(500) / incompatible(404)`, pid+version must match (`packages/client/src/service-probe.ts:49-90`) | one `server.info` with a 2 s timeout (§D1) | yes, the three states; 404 never means "replace" |
| Start on demand | no lock at all: contenders spawn, whoever binds the port wins, losers exit 0, pool backs off, max 2 alive (`packages/client/src/service-contender.ts:14-24,61-118`); pre-bind incumbent check (`packages/cli/src/server-process.ts:74-78,169-197`) | `start.lock` wx + `server.lock` (§2.10) | no (one spawn beats a race); adopt only the incumbent re-check |
| Stale pid | `/api/info` pid must equal the file's; after 3 timeouts SIGTERM then SIGKILL, remove the file only if still `same()` (`packages/client/src/effect/service.ts:174-197`) | pid liveness + `server.info` (§3) | yes — escalation and the `same()` guard |
| Auth | basic auth `opencode:<password>`, password persisted in a second 0600 file so restarts stay reachable (`packages/cli/src/services/service-config.ts:183-192`) | 32-byte token in the slot; `envKey` HMAC (§2.2) | no — a persisted password is a downgrade |
| Scope | one service per home *and channel*: latest/dev/beta/next share `service.json`, others hash (`service-config.ts:41-60`); projects are `Location`s in one process | one daemon per home+build+`envKey`, one runtime per project | equivalent, nothing to take |
| Project/cwd per session | per **request**: `location[directory]` query or `x-opencode-directory` header, default `process.cwd()` (`packages/server/src/location.ts:57-65`); PTY cwd defaults to it (`handlers/pty.ts:45`) | `?project=` per connection (§2.3), `server.session { cwd }` (§2.6) | no |
| Env per session | client PUTs its whole env minus `OPENCODE_PASSWORD` (`packages/cli/src/env.ts:15-21`, `session-target.ts:77-80`), memory-only Map keyed by session (`packages/core/src/session/environment.ts:17-30`), used only for local shells (`packages/core/src/shell.ts:971-973`) | allowlisted daemon env + per-thread env (§2.7, chunk C) | the operation shape yes, the contents no (that is the Codex #60332 bug class) |
| Per-project idle unload | 60 min default, per-project `experimental.location_idle_timeout`, sweep 1 min, durable events touch it; blocked while **retained** (open terminal/MCP socket) or **occupied** (active execution, waiting on a question/tool, running background job) (`packages/core/src/location-activity.ts:30,46-48,56-68,93-118`) | 10 min, `connections=0`, no bound sessions, `runs.driving` empty (§2.4) | yes — the occupied/retained split, see changes |
| Daemon exit | none: it lives until `service stop/disable`, a version replace, or its registration being replaced (5 s self-evict poll, `service-registration.ts:47-74`) | 5 idle minutes (§2.8) | no — deliberate (Codex #48195 class) |
| Version mismatch | policy `ignore|replace|error`, default ignore-with-warning (`packages/cli/src/services/server-connection.ts:45-65,89-98`); replace = stop + PTY handoff, so in-flight turns die after the 10 s deadline (`service.ts:98-104`, `packages/cli/src/shutdown-deadline.ts:5`) | older build drains, never killed mid-turn (§2.9) | no; adopt warn-on-explicit-url |
| Crash recovery | boot resumes sessions whose execution claim was never released, replayed from durable event history (`packages/server/src/process.ts:272-273`, `packages/core/src/session/execution/restart.ts:428`, `packages/server/src/workerd.ts:77-80`) | `runs.recover` per project, leases respected; chunk H | same idea (claim in the journal); confirm H is the whole mechanism |
| Terminal closes mid-turn | turn is server-owned and keeps running; the client's job is reconnect — on a transport error it calls `ensure()` and retries (`packages/cli/src/mini.ts:147-175`); only `opencode run` cancels on SIGTERM (CHANGELOG:617) | finalizer interrupts runs it started unless `/detach` (§2.6) | no (user MUST) — but adopt the reconnect |
| Client env hygiene | service env comes from its config and `XDG_STATE_HOME` is stripped so tool shells cannot find the daemon (`service-config.ts:137-141`; CHANGELOG:1194) | allowlist keeps every `MAOCODE_*`, so `MAOCODE_SHARED_SERVER*` reaches every tool | yes |
| PTY terminals | separate Rust daemon per server process under `state/pty/<uuid>`, one owner connection; owner disconnect stops every terminal unless a `prepare_handoff` ticket was taken (`packages/process-daemon/README.md:14-38`, `packages/process-daemon/src/daemon/unix.rs:25-66`, `packages/core/src/persistent-pty/daemon.ts:198-215,236-260`) | none: our terminals are clients | no |

Their own scars (CHANGELOG.md): `:1177` sessions running long tools or waiting for input were evicted, fixed with a 24 h cap; `:1475`
idle timeout made configurable; `:1934` subagent notices lost on eviction; `:1187,:1193` concurrent registration writes (Windows
locks); `:1194` service state dir leaking into tool shells; `:131` service unresponsive at startup with a large DB WAL; `:128`
`service set password` wrote the password to the log; `:757` local requests going through environment proxies.

Changes worth making to our chunks (everything else: none):
1. **B4/B8** — unload a project only when no run holds a live lease, no run waits on a question/approval, and no subagent job runs;
   add a B8 case where a run blocked on a question outlives `sharedServerProjectIdleMinutes` and stays loaded (their `:1177`).
2. **A4/D1** — make the readiness probe answer `ready | starting | failed`: a daemon that answers 5xx on `server.info` gets its slot
   removed and an in-process hint immediately instead of a 15 s wait.
3. **A1/A4** — exclude `MAOCODE_SHARED_SERVER` and `MAOCODE_SHARED_SERVER_*` from `allowedNames` *and* from `envKey`: test knobs must
   not reach tool shells or split daemons.
4. **D1/E3** — give the attach result a `reconnect()`: on a transport error re-resolve the slot (start one in `auto`), re-open
   `server.session`, re-`bind`. `Draining` takes the same path. Only if that fails fall back in-process with the hint. This is the one
   real gap: our thin REPL has no recovery from a daemon restart.
5. **D1** — an explicit `--remote` / `mao tui --url` must not gate on `buildKey`; warn and continue (their `server-connection.ts:45-48`).
6. **D2/§2.8** — `mao server stop --now` escalates SIGTERM → 10 s → SIGKILL and removes only slot files whose pid is still ours
   (`service.ts:184-196`).

## Lead decisions on the opencode comparison (2026-11-26 12:00)

Adopt all 6 recommended changes above (unload never while a run waits on a question/approval or a subagent job runs;
readiness ready|starting|failed with fast fallback on 5xx; drop MAOCODE_SHARED_SERVER* from the allowlist and envKey;
reconnect() on the thin client before falling back in-process; explicit --remote / --url warns on a build mismatch
instead of refusing; `mao server stop --now` escalates SIGTERM → 10 s → SIGKILL and unlinks only its own slot files).
Chunk H keeps the run journal's leases (our journal already is the durable claim) and adds the project filter; no new
claim column.
