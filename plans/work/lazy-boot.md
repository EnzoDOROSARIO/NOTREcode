> Status (2026-11-27): **Partly landed**. A and C–F (bundled supervisor, lazy entries, first-use signing, narrow query boot), G measurement: ysvqlwml, uowrxxvz, mlpzuzps, kxowrsvw, tkwlkrlm, solupwuw, yqulqrow; B is external; exact G script not present.

# Plan: lazy-boot — load only what a one-shot `mao` command needs

Base `main@origin` = `e769c52a`. Executors: `node tooling/agent-workspace/main.ts <name>` → `/Users/astahmer/dev/maocode-threads/agent-<name>`,
then `jj new main@origin` + `pnpm install --offline --frozen-lockfile` inside it. Read AGENTS.md + PRINCIPLES.md and
`.agents/skills/plan-and-delegate/references/executor-brief.md`. `node --run <script>` (arguments after `--`), never
`pnpm run`. Default test timeout 2 s. Planner prototype lived in `agent-p-lazy-boot` (removed; nothing committed; its
profile.ts diff was `/private/tmp/claude-501/…/scratchpad/p2-prototype.diff`, reproduced as steps C1–C4 below).

## 1. Goal and evidence (Apple M4, Node 24.11.1, hyperfine 2.0.0, 2026-11-26 17:16–17:50, load 19–46: other agents)

Metric: retired **instructions** (median of 6–15 runs, `--warmup 2`; load barely moves them) + CPU ms. A copy of
`~/.maocode` (profile `alex`, extends `full`) as `MAOCODE_HOME`, in an empty project dir. Module counts from a
`module.registerHooks` load hook; CPU split from `--cpu-prof`.

| Command (today's main) | Source: instr · CPU · modules | Bundle `dist/mao.mjs`: instr · CPU · chunks | `node -e 0` |
|---|---|---|---|
| `accounts list` | 9 255 M · 1 718 ms · 1 221 | 3 310 M · 641 ms | 263 M · 33 ms |
| `status` | 8 471 M · 1 617 ms · 1 111 | 2 818 M · 553 ms | |
| `threads list` | 8 566 M · 1 605 ms · 1 113 | 2 992–3 096 M · 555–652 ms · 145 / 3.9 MiB | |
| `-h` (root help, whole manifest) | 3 288 M · 587 ms · 350 | 1 697 M · 300 ms | |

Where `threads list` goes: from source 60–75 % is the loader (resolve + read + strip + compile), 6 % module evaluation,
15–25 % runtime (boot + op); the op itself is a few ms. Bundle: loader 25 %, evaluation 21 %, runtime 39 %.
Built-in setups (steady state, source): **42 setups in an 85 ms window**; hot: `task-collab` 47–75 ms (federation
migrations + installation key at setup), `secrets` 24–57 ms, `compositions` 16–50 ms. `accounts list`: 68 setups / 137 ms.

Root causes (import chains from the hook, `first importer ← …`):
1. **Every generated command imports the whole capability graph.** `withCliRuntime` → `import('./profile.ts')`, whose
   *static* imports are `@maocode/models` (103 modules), `@maocode/agent-loop`, `tools-core`, `workspace-jj`,
   `instructions`, `memory` (profile.ts subtree: 287 modules) even with `capabilities: []`.
2. **`@maocode/runtime`'s `builtins.ts` statically imports every built-in's code** (subtree 223 modules):
   `collab-builtin.ts → task-collab → federation`, `observability-builtin.ts → tracing-entry → otlp`, `dsh-ports`,
   `backlog-builtin.ts → @maocode/backlog`, `members`, `discovery`, `mcp/plugin`. The `load:` laziness exists
   (`builtin({ load })`), but these entry files bypass it.
3. **Every enabled built-in sets up for every command**: `threads.list`'s plan (`ops explain threads.list`) has 4
   contributors (policies admit, tracing around, threads impl, members finalize) but ~45 built-ins boot.
4. The bundle loads server code for a read: `effect/http` 227 K rendered (FindMyWay router), `effect/cli/Prompt` 52 K,
   JSON-Schema document 25 K are in `threads list`'s loaded chunks.

## 2. Levers measured (prototypes, same session)

| Lever | `threads list` source | bundle | Verdict |
|---|---|---|---|
| L0 global `mao` runs the bundle (launcher) | 8 566 → **2 992 M** (−65 %), CPU 1 605 → 555 ms | — | **do (B, A)** |
| L1 profile.ts capability entries lazy (`load:` + `./settings` subpaths) | 8 566 → 7 604–7 738 M, 1 114 → 965 modules | 3 057 → 2 996 M | **do (C)** |
| L1b runtime built-in entries import only settings/contracts | not prototyped (subtree 223 modules ≈ −1 G est.) | small | **do (D)** |
| L2 narrowed one-shot boot (only the op's contributors; config-emulated) | 7 728 → 6 472 M (802 modules) | 2 996 → **2 449 M** (74 chunks / 1.8 MiB), plan hash identical `eabfad54` | **do after C/D, Opus (F)** |
| L3 task-collab identity on first sign, not at setup | −47–75 ms wall per command | same | **do (E)** |
| `effect` barrel → subpaths, load hook (lead's question a) | +200 M narrowed, +700 M `accounts` (vs equal-overhead no-op hook); −58 modules | n/a | **reject** |
| `effect` barrel → subpaths, one-time codemod | same graph as the hook ⇒ same +resolutions; isolated ceiling −315 M (barrel 1 501 M vs our 37 subpaths 1 186 M) | identical output | **reject** |
| Rolldown/`sideEffects` plugin for Effect (lead's question b) | — | barrel vs subpath entry: byte-identical (76 914 B, 69 modules); effect declares `sideEffects` | **nothing to win** |
| V8 startup snapshot (`--build-snapshot`) of the bundle | — | Effect+kernel snapshot works but tiny (308 → 289 M); whole CLI fails: a dependency `createRequire('node:http')`s at module eval → `global handle not serialized: HTTPParser` | **CANDIDATE spike, not now** |
| `NODE_COMPILE_CACHE` | — | plans/20: 687 → 691 M | stays rejected |

Effect straight answer: **neither a load hook nor a codemod pays.** From source our graph already needs 174+ Effect
modules (1 186 M of the barrel's 1 501 M); splitting 291–520 barrel imports into per-module `import * as X from
'effect/X'` adds ~3 000 package-`exports` resolutions, which cost more than the 58 modules saved (hook: no-op +131 M,
string rewrite ≈ free; the A/B with equal hook overhead is +200 M / +700 M). The platform-node barrel was different: it
dragged `http`/`ws`. In the bundle rolldown already shakes Effect per statement; Effect is 38–45 % of loaded code because
we *use* it, and what we do not need (`effect/http`, `cli/Prompt`) is an eager-chunk leak (§1.4), fixed by lazy
boundaries, not by an import transform.

What the 2026-11-25 lazy-plugins REJECTED missed: it measured idle **memory** in the REPL and said one-shot core
commands "never boot the capability entries" — false today: every generated command imports profile.ts' graph (cause 1)
and boots ~45 built-ins (cause 3). Its reasons 2–4 (boot-time calls, the first REPL turn needs everything, a kernel swap
reruns every setup) still hold for REPL/`serve`: keep it REJECTED there. L2 is different: no swap and no lazy stubs —
the plugin set is chosen **before generation 1** from a cached map, only for unary **query** operations.

Research (how others do it): VS Code activates extensions by declared events, so unused ones never load
([activation events](https://code.visualstudio.com/api/references/activation-events)) — L2 is that, with
`ops explain` as the declaration. Next's `optimizePackageImports` rewrites barrel imports
([Vercel](https://vercel.com/blog/how-we-optimized-package-imports-in-next-js)) — pays in browsers and dev servers where
each module is a request, not here (measured). Vite pre-bundles many-module deps
([Vite](https://vite.dev/guide/dep-pre-bundling)) — our equivalent is running the rolldown bundle (L0). Deno and Node
snapshots ([Deno](https://deno.com/blog/roll-your-own-javascript-runtime-pt3),
[Node `--build-snapshot`](https://nodejs.org/api/cli.html): single entry, built-ins only, no user-land modules) —
blocked for us by I/O at module eval. Bun `--bytecode` ([Bun](https://bun.com/docs/compiler/bytecode)) already ships
(plans/20: −30 % vs the Node bundle). opencode's perf work is about not initialising dynamic-import-only subgraphs
([perry#10106](https://github.com/PerryTS/perry/issues/10106)) — causes 1–2 here. Node compile cache
([node:module](https://nodejs.org/api/module.html)): no gain on minified lazily-compiled chunks (plans/20).

**User-facing outcome** (this machine, CPU time ≈ idle wall): `mao threads list` 1 605 ms → ~555 ms (L0) → ~500 ms
(L0+C+F); `mao accounts list` 1 718 ms → ~640 ms (L0); in a source checkout (`node apps/cli/src/main.ts`)
`threads list` 8.6 G → ~6.5 G instr (C+D+F). Unverified until each chunk's own bench (§5).

## 3. Chunks and owners

| Chunk | Executor | Files |
|---|---|---|
| A supervisor from the Node bundle | Flash | `plugins/processes/src/supervisor/client.ts`, new `plugins/processes/src/supervisor/entry.ts`, new `plugins/processes/test/supervisor-entry.test.ts` |
| B launcher runs the bundle | lead (nixfiles) | `~/.config/nixfiles/modules/dev-clis.nix`, `hosts/macbook/default.nix` (mao `build`) |
| C profile.ts capability entries lazy | Flash | `apps/cli/src/profile.ts`, new `apps/cli/src/capabilities.ts`, `apps/cli/src/exposed/call.ts`, `plugins/models/package.json`, `plugins/agent-loop/package.json`, `apps/cli/test/cli.system.test.ts` |
| D runtime built-in entries lazy | Flash | `packages/runtime/src/{collab,observability,dsh-ports,backlog,members,discovery}-builtin.ts`, `packages/runtime/src/builtins.ts` (mcp entry only), `packages/runtime/test/builtin-imports.test.ts` (new) |
| E task-collab identity on first sign | Flash | `plugins/task-collab/src/plugin.ts`, `plugins/task-collab/test/*.test.ts` |
| F narrowed one-shot query boot | Opus (after C, D land) | `apps/cli/src/exposed/{manifest,call}.ts`, `apps/cli/src/runtime.ts`, `packages/runtime/src/builtins.ts` (`resolveBuiltins`), tests |
| G bench | Flash (after C) | new `apps/cli/bench/one-shot.ts` |

Do NOT touch: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/*`, `.agents/skills/*`, `packages/kernel/**` (F does not
need a kernel change), `apps/cli/src/main.ts`, `apps/cli/src/command-table.ts`. C and F both touch `call.ts`: F
rebases on C. D and F both touch `builtins.ts`: D only the import lines, F only `resolveBuiltins`.

## 4. Steps

### Chunk A — `mao __supervisor` from the Node bundle (Flash)
Today `client.ts:73-79` picks `node daemon.ts` when the file exists, `execPath __supervisor` inside `$bunfs`, else
`undefined` ⇒ a Node bundle (`dist/mao.mjs`, no `daemon.ts` next to chunks) refuses `processes.start`.
1. New `entry.ts`: `export const supervisorEntry = (facts: { readonly daemonExists: boolean; readonly daemonFile: string;
   readonly execPath: string; readonly script: string | undefined }) => …` returning `{ command, args } | undefined`:
   daemon exists → `[execPath, daemonFile]`; script in `/$bunfs/` → `[execPath, '__supervisor']`; script ends in
   `.mjs` → `[execPath, script, '__supervisor']` (main.ts already routes `__supervisor`); else `undefined`.
2. `client.ts`: replace the ternary with `options.command ?? supervisorEntry({ … })`.
3. Test (write first, with only the old three branches inlined in `entry.ts` it fails): four cases, the `.mjs` one
   expects `{ command: '/n/node', args: ['/x/dist/mao.mjs', '__supervisor'] }`.
   Check: `pnpm exec vitest run plugins/processes/test/supervisor-entry.test.ts` → 4 passed.
4. Manual proof (report, no test): `node apps/cli/build.ts --no-binaries --out-dir /tmp/lb-a/dist`, then
   `MAOCODE_HOME=/tmp/lb-a/home node /tmp/lb-a/dist/mao.mjs processes start --help` and start/stop one `sleep 30`
   process; before the fix it answers the "cannot start a supervisor" refusal.

### Chunk B — the global `mao` runs the bundle when it is current (lead, nixfiles)
Measured: a `find -newer` walk of the checkout costs 62–104 ms (1 812 files) — too slow for a 50 ms budget. A stamp costs
two `read` builtins (no fork): the checkout is a jj workspace in a git worktree whose `HEAD` equals jj `@-` (verified:
`2571eadc…` both), and `mao-update` refuses local edits.
1. `mao` `build` option (hosts/macbook): `node apps/cli/build.ts --no-binaries && git -C "$PWD" rev-parse HEAD >
   apps/cli/dist/.source-commit` (or read `$gitdir/HEAD` like `behind_hint`).
2. Launcher (dev-clis.nix, after `resolve_node`): if `$MAO_SOURCE` is empty, `$checkout/apps/cli/dist/mao.mjs` exists
   and `read -r built < dist/.source-commit` equals the worktree `HEAD` → `script=$checkout/apps/cli/dist/mao.mjs`;
   otherwise the source entry (today's path). The bundle's shebang flags are read the same way.
3. Check: `hyperfine -N --warmup 3 'mao --version'` before/after (expect ±5 ms) and `mao threads list` instructions
   (expect ≈ the bundle row of §1). `MAO_SOURCE=1 mao --version` still runs the source.
4. Must work from the Node bundle first: A (supervisor); `mao serve` and the shared server (attach.ts uses
   `host.script`: OK, covered by `bundle-serve.system.test.ts`); hot `*.plugin.ts` files (loaded from sources by the
   plugin host: OK per plans/20); `mao upgrade` kind detection (`script` under the checkout → `source`: OK);
   completions (`mao-update` runs the launcher). Trap: source and bundle share `cache/cli-commands/<project>.json` and
   the key includes the build, so alternating source/bundle rewrites it (one full boot) at each flip.

### Chunk C — capability entries load their plugins on demand (Flash)
1. New `apps/cli/src/capabilities.ts`: move `capabilities` and `Capability` from profile.ts verbatim; profile.ts
   re-exports them (`export { capabilities, type Capability } from './capabilities.ts'`); `exposed/call.ts:7` imports
   from `../capabilities.ts`.
2. `plugins/models/package.json` exports `"./settings": "./src/config.ts"`; `plugins/agent-loop/package.json` exports
   `"./settings": "./src/settings-contracts.ts"` and `"./thread-settings": "./src/thread-settings.ts"`.
3. profile.ts: the static imports of `@maocode/agent-loop`, `@maocode/instructions`, `@maocode/memory`,
   `@maocode/models` (values), `@maocode/tools-core`, `@maocode/workspace-jj` and `./context-env.ts` go; Schemas come
   from the new subpaths; `ScriptedStep` stays `import type`. Entries `models`, `tools`, `instructions`, `memory`,
   `workspace`, `agent-loop` switch from `plugins: config => [...]` to `load: async config => { const { x } = await
   import('…'); return [...] }` (same bodies). `configApprovals` becomes a function taking `approvalsPlugin`.
4. Test first (fails on main): in `cli.system.test.ts` `lazyDependencies`, add `{ callers: [profile ?? ''], marker:
   <string literal unique to plugins/models/src/provider.ts>, what: '@maocode/models from the profile' }` and the same for
   `plugins/agent-loop/src/plugin.ts` and `plugins/workspace-jj/src/plugin.ts` (pick markers with `grep -c` = 1 chunk).
   Check: `pnpm exec vitest run apps/cli/test/cli.system.test.ts -t "mao bundle"` red before, green after.
5. Check: `node --run typecheck` (0 errors in these files); `pnpm exec vitest related apps/cli/src/profile.ts --run`.
   Bench (report): module count of `node apps/cli/src/main.ts threads list` 1 113 → ~965 (G's script).

### Chunk D — runtime built-in entry files import only Schemas (Flash)
For each file: keep `builtin({ … config, manifest })` static, move plugin *code* behind `load: async () => (await
import('…'))`. Targets (from the import chains): `collab-builtin.ts` (task-collab, federation), `observability-builtin.ts`
(tracing-entry/otlp), `dsh-ports-builtins.ts`, `backlog-builtin.ts`, `members-builtin.ts`, `discovery-builtin.ts`, and
`builtins.ts` lines that import plugin code for the `mcp` entry (it already uses `load`; check `McpConfig` comes from a
Schema-only module). A config Schema that lives in a plugin's index gets a `./settings` export like C2.
1. Test first: new `packages/runtime/test/builtin-imports.test.ts` reads each `packages/runtime/src/*-builtin.ts` and
   `builtins.ts` source and fails when a *static, value* `import … from '@maocode/<plugin>'` names a bare package or a
   subpath other than `/contracts`, `/settings`, `/options`, `/schemas` (regex over `^import (?!type)`). It lists today's
   offenders (red), then green after the moves. Same idea as `packages/transport/test/no-node-imports.test.ts`.
2. Check: `pnpm exec vitest run packages/runtime/test` (2 s timeout; rerun a timeout alone) and `node --run typecheck`.
3. Bench (report): `threads list` module count and instructions from source (G).

### Chunk E — task-collab signs with a key it loads on first use (Flash)
`plugin.ts:81-82` runs `loadInstallationIdentity` (federation migrations + key read/creation) and `KeyIdentities` in
setup: 47–75 ms on every command. Wrap both in `Effect.cached` inside setup (provide `cryptoLayer` as today) and
`yield*` the cached effect where `identity.sign`, `identity.did` and `keys.verify` are used.
1. Test first: boot the plugin on a fresh SQLite (existing task-collab test harness), assert the federation migration
   table is absent after setup (find its name in `plugins/federation/src/store.ts` `migrations`), present after the first
   signing operation, and that two concurrent signing calls create one key (Deferred-gated, no sleeps).
2. Check: `pnpm exec vitest run plugins/task-collab/test` green.

### Chunk F — narrowed boot for one-shot query commands (Opus, after C and D)
Design (sound by construction, no kernel change): the manifest refresh already boots the full runtime
(`exposedManifest.write(kernel)`). Bump the manifest format and record, per operation, the **built-in entry ids** of its
owner and every contributor (from the generation's plan, mapped through `resolveBuiltins().members`). A generated
command whose operation is a `query`, with no plugin files (`pluginLoad` resolves `off`), running a bundle
(`globalThis.MAO_BUILD_ID` defined: in a source checkout a plugin edit does not change the key) and a fresh manifest,
boots `builtins` = closure: entries of the op; then repeatedly add every contributor entry of every operation owned by
an entry in the set; then `manifest.requires.plugins`; plus `runs` (boot recovery) and `plugin-manager`.
1. A nested invoke of an operation outside the set fails with the kernel's unknown-operation error: catch exactly that
   tag in `call.ts` and rerun the command once with the full boot (queries are side-effect free, so a rerun is safe).
2. Never write the manifest from a narrowed boot (its generation identity differs and would overwrite the full map).
3. Tests first: (a) for `threads.list`, `accounts.list`, `ops.list`-style queries, the narrowed generation's plan hash of
   **every** operation it holds equals the full generation's (`ops explain --json` `planHash`); (b) a fixture query whose
   impl invokes an operation of an excluded built-in returns the same output as the full boot (rerun path); (c) a
   mutation never narrows. Authz: no new operation; exposure unchanged.
4. Bench: `threads list` bundle 2 996 → ~2 450 M (§2).

### Chunk G — `apps/cli/bench/one-shot.ts` (Flash)
Builds the bundle into a temp dir, copies nothing from `~/.maocode` (fresh home + one `threads new`), runs `-h` first
(manifest), then hyperfine (`-N --warmup 3 --runs 10 --export-json`) over `accounts list`, `status`, `threads list`,
`-h` for source and bundle, and prints median instructions, CPU, module count (a `--import` count hook lives in the
bench folder; benches are allowed `node:module` only with the reasoned `oxlint-disable-next-line` + listing in
`packages/transport/test/no-node-imports.test.ts` — if that is refused, count chunks from the bundle instead).

## 5. Done criteria (per chunk, then once for the batch)
1. A: `pnpm exec vitest run plugins/processes/test/supervisor-entry.test.ts` → 4 passed.
2. C: `pnpm exec vitest run apps/cli/test/cli.system.test.ts -t "mao bundle"` → passed (red on main).
3. D: `pnpm exec vitest run packages/runtime/test/builtin-imports.test.ts` → passed (red on main).
4. E: `pnpm exec vitest run plugins/task-collab/test` → passed.
5. All: `node --run typecheck` 0 errors, `node --run lint` clean, `pnpm exec oxfmt <files>`; `node apps/cli/bench/one-shot.ts`
   before/after numbers + `uptime` in each commit body.

## 6. Traps
1. The first run after any source edit refreshes the command manifest (key changes) and boots everything: 1 222 vs 1 114
   modules. Always warm up (`-h` once, hyperfine `--warmup ≥ 2`).
2. Load 19–60 here: compare instructions, not wall. Rerun a 2 s test timeout alone before calling it a failure.
3. Disabling `mcp` changes the CLI: the exposure catalog lives in mcp (`plugins/mcp/src/harness-exposures.ts`), so the
   regenerated manifest loses `cli.capabilities` and commands boot every capability (measured 1 055 modules).
4. Build outputs inside a jj workspace: jj refuses to snapshot files > 12 MiB; build with `--out-dir /tmp/…`.
5. A `module.registerHooks` hook costs ~+2 % by itself (no-op hook 6 338 → 6 469 M): do not ship one for speed.
6. `node --run` forwards arguments only after `--`.

## Lead decisions 2026-11-26 18:00

1. B: the launcher trusts the commit stamp (maocode-main is never edited by hand); `MAO_SOURCE=1` forces source. No per-call dirty check.
2. F narrows only from the bundle; source mode keeps the full start.
3. F's per-operation built-in set in the cached command manifest is approved (user asked for "load only what's needed"); chunk F adds the decision row to plans/03 in its own docs commit.
4. Snapshot spike: CANDIDATE row in plans/20, not a chunk.
5. Order: A ∥ C ∥ E ∥ G now, D after C, B (lead, nixfiles) after A, F after C+D.
