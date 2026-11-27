> Status (2026-11-27): **Decided against**. Do not load each plugin on first invoke; the separate MCP tool-id and manifest work landed in zlwkqnkr and swoxurtm.

# Plan: lazy-plugins — load each built-in on first use? Verdict: NO (measured). Do the mcp idle-heap follow-up instead.

Base measured: `main@origin` + x-rss commit `yvmykvkv` (lazy SDKs/parse5/yaml, `--max-semi-space-size=2`), Node 24, this Mac,
2026-11-25 23:10–23:55, **load average 33–60** (other agents). Metric: `phys_footprint` at REPL prompt + 3 s
(`footprint -p`, method of `bench/perf-budgets-2026-11-25/rss.ts`), `node --max-semi-space-size=2 dist/mao.mjs --profile minimal repl`,
median of 5 unless noted. Module/byte counts: `module.registerHooks` load hook + sourcemap attribution (`/tmp/rss-p/tools/{hook.mjs,attr.py}`).
Prototype lived in a scratch workspace (`agent-p-lazy`), abandoned and removed; nothing of it is committed.

## 1. Verdict in numbers

| Variant (REPL idle) | JS loaded | Footprint MB (samples) | Median |
|---|---|---|---|
| Baseline: every capability on (x-rss trims + flag) | 101 chunks / 2 324 KiB | 77 77 77 73 74 · 78 74 74 73 77 | **74–77** |
| Prototype: `watchtower` lazy (`lazyPlugin` wrapper, below) | 101 / 2 248 KiB (−79 KiB) | 75 73 72 70 75 | 73 (≈ −1, noise) |
| Upper bound A: 14 "lazy-safe" built-ins **disabled** (no contracts either) | — | 66 68 61 67 71 | 67 (−10) |
| Upper bound B: 30 optional built-ins disabled (keeps threads runs usage plugin-manager models tools agent-loop config) | 61 / 1 649 KiB | 53 50 53 52 52 | 52 (−25) |
| Only `mcp` disabled | 99 / 2 180 KiB (−68) | 56 53 57 | **56 (−18)** |
| Only `self-improve` / `triggers+goals` / `inbox` / `workspace+checkpoints+code-intel+artifacts+reviews` disabled | — | 73 73 65 / 71 72 64 / 73 74 66 / 74 63 77 | 73 / 71 / 73 / 74 (noise) |

One-shot (peak footprint, `/usr/bin/time -l`, 5 runs): `--version` lazy 37 37 37 39 36 vs eager 36 36 37 39 37;
`threads list --json` lazy 55 55 57 58 76 vs eager 56 58 55 57 59 → **no change**: one-shot core commands never boot the
capability entries (`withCliRuntime({ capabilities: [] })`), and the runtime built-ins they do boot cannot be lazy (§2).

Cold first call of a lazy operation (`MAO_LAZY_TRACE`, import of the chunk + plugin setup, `ops run watchtower.sources`):
6.4 6.5 2.6 6.6 ms, one 131.8 ms outlier under load. Eager pays the same once at boot. Latency is not the problem; the gain is.

Why no:
1. **The JS bytes are not where the memory is.** 1 MiB of code ≈ 13–16 MB footprint here, so even every lazy-safe plugin
   (§2, ≈ 300–400 KiB of implementation once contracts stay eager) gives ≤ 5–7 MB, and upper bound A (contracts gone too) is −10.
   The 45–50 MB estimate in rss.md is below even upper bound B (52 MB with 30 built-ins entirely off).
2. **Boot calls defeat laziness.** The REPL calls `sessions.sources` within seconds of the prompt (onboarding check,
   `plugins/plugin-manager/src/onboarding.ts:214`), so lazy `sessions` loaded at idle anyway (7.8 ms). Every plugin with an
   onboarding `check`, a `health` probe or a UI/status read has the same fate.
3. **The first REPL turn loads nearly everything.** A turn invokes `messages.send`, `runs.start`, `models.invoke`,
   `agent.run`, `fs.*`, `shell.run`; their admit/prepare/around/finalize/observe contributors (table §2) must exist
   *before* that first call, so they are eager by construction. Laziness only saves memory for a REPL nobody types into.
4. **Kernel-level swap-on-first-use is expensive and risky.** `buildGeneration` (packages/kernel/src/kernel.ts:221) reruns
   *every* plugin's setup (fibers, migrations, caches) on a swap; a lazy-activation swap would do that per first call of
   each lazy plugin, and guards contributed by a not-yet-loaded plugin would be missing on that first call unless the
   manifest declared them — which forces those plugins eager anyway.
5. **The real lever is `mcp` (−18 MB for −68 KiB of code)**: `heapUsed` 42.8 → 30.5 MB, `old_space` 33 → 23 MB when off.
   Something in mcp's setup or a boot-time `tools.list` retains ~10–12 MB of live objects (suspects in §4). That is a
   targeted fix, not an architecture change. → follow-up task below.

## 2. Inventory (who could be lazy), dumped from generation 1 of the REPL boot

Lazy is safe only when a plugin contributes nothing but `impl` on its own operations, forks no fiber at setup, and has
no boot-time caller. Contributions per plugin (own impls; everything else):

1. **Must be eager — guard/observer/wrapper on another plugin's operation**: approvals (admit ×8 on fs/shell/processes),
   mcp (admit ×154), self-improve (around ×158), inbox (observe ×9 on runs/messages), artifacts (prepare messages.send,
   models.invoke; around runs.*), reviews (prepare/finalize messages.send), workspace-jj (around messages.send,
   threads.create), checkpoints (around runs.start), handoff (around agent.run), code-intel (finalize fs.write/edit/applyPatch),
   agent-loop (admit runs.approve, impl runs.body), goals (impl triggers.*; observe triggers.admit), ai-accounts-models
   (around models.invoke), agent-mail (observe inbox.markRead), cli-context-env (around shell.run), models-* (impl models.invoke).
2. **Must be eager — boot fibers / recovery**: runs (recovery, timers, lease), triggers (scheduler), goals, inbox
   (detached taps drained on close), mcp (endpoint, server clients), config (live config), presence.
3. **Lazy-safe in shape** (own impls + static `finalize tools.exposed` / `ui.contributions` lists, which would have to
   move to an eager surface module): watchtower (−79 KiB measured), plugin-manager (99 KiB, but onboarding/status call it),
   sessions (22, called at boot), processes (17), docklayout (22), memory (11, statically imported by profile.ts:4),
   instructions (10), delegation (9), skills (7), backup, health, decisions, web-tools (25). Sum ≈ 300 KiB of
   implementation → ≈ 4–5 MB at best, ≈ 1 MB per measured plugin.

## 3. What the prototype was (so nobody rebuilds it to find out)

`packages/runtime/src/lazy-plugin.ts` (scratch): `lazyPlugin({ id, version, operations, load })` returns a `Plugin`
whose `operations` come from the `./contracts` subpath and whose setup registers one `impl` (`name: 'lazy'`) per own
operation; the impl runs `Effect.cached` of `import(load) → plugin.setup` provided with the stub's generation `Scope`
and captured context, refuses (defect) any contribution that is not an own-operation `impl`, then delegates to the real
`run` (`Stream.unwrap` for streaming kinds). No kernel change; make-before-break, pins and arrangements untouched.
Wired in `apps/cli/src/profile.ts` `watchtowerEntry` (weekly run kind kept eager via a `./weekly` subpath) and
`sessionsEntry`. Costs found: contribution names change (`<id>/lazy`), so `explain` and the plugin hash differ from the
eager plugin; a lazy plugin's setup failure turns into a defect on its first call instead of a boot diagnostic.

## 4. Follow-up task to run instead: `mcp-idle-heap` (planner first, then Flash)

Goal: find what retains ~10–12 MB of old space when `mcp` is on, cut it, and gate it. Steps for its planner:
1. Reproduce: two homes, one with `{"plugins":{"builtin":{"mcp":{"enabled":false}}}}`; `node --max-semi-space-size=2
   --heapsnapshot-signal=SIGUSR2 dist/mao.mjs --profile minimal repl`, snapshot at prompt + 3 s in both, compare
   retainers (Chrome DevTools "Comparison", or `/tmp/rss-p/tools/hp.py`).
2. Suspects, in order: (a) a boot-time `tools.list` (`apps/cli/src/exposed/manifest.ts:179` refresh, or agent-loop
   `deferred.ts:32`) computing `jsonSchemaOf` for every operation — Effect's `SchemaAST` memoizes `toType`/`toEncoded`/`flip`
   per AST (`node_modules/effect/src/SchemaAST.ts:4752,4801,4841`), and module-level ASTs never die, so every derived AST
   stays; (b) 154 admit closures + compiled plans per exposed operation; (c) `makeEventHub({ retain: 256 })`
   (`plugins/mcp/src/plugin.ts:178`); (d) `harness-exposures.ts` (32 KiB of exposure data).
3. Gate: extend `bench/perf-budgets-2026-11-25/rss.ts` with an "mcp off" variant so the delta stays visible.

## 5. If the user still wants lazy built-ins anyway (not recommended)

Only chunk worth doing: wrap `watchtower` + `processes` + `docklayout` + `skills` + `delegation` with the §3 helper
(promote it to `packages/kernel` as `definePlugin`-sibling only if a third-party needs it). Tests that fail first:
1. `apps/cli/test/cli.system.test.ts`: the chunk holding `watchtower.featuremap`'s implementation marker
   (e.g. a string from `plugins/watchtower/src/catalog.ts`) is not in `eagerChunks({ entry: profile })` (same pattern as
   the x-rss lazy-dependency assertion).
2. `packages/runtime/test/lazy-plugin.test.ts`: a lazy plugin whose real setup returns an `admit` on its own operation
   fails its first call with a defect naming the plugin (proves the shape check); a lazy plugin's first call runs setup once
   under 2 concurrent callers (Deferred-gated, no sleeps).
Expected gain ≈ 1–3 MB idle, 0 MB one-shot, 0 MB after the first turn. Decide with the user before spending on it.

## 6. Do NOT touch / traps

1. Do not touch: other session's files (`apps/web/**`, `plugins/webmcp/src/driver.ts`, `plans/28-*`, `.agents/skills/real-model-ui-qa`),
   x-rss files (`apps/cli/src/main.ts` L1, `apps/cli/src/lkg/shim.ts`, `bench/perf-budgets-2026-11-25/rss.ts` until x-rss lands),
   `plans/03-harness.md`, `plans/14-*`, `plans/17-*` (lead).
2. Footprint under load average > 30 swings ±6 MB per sample: interleave variants, ≥ 3 samples, report medians and `uptime`.
3. A concurrent rebase in the shared repo split my scratch commit into a divergent pair mid-run (`jj new` on another
   agent's `@`): base scratch work on `main@origin`, or re-check `jj log -r @-` before each build.
4. Plan/bench numbers here come from bundles built by `/tmp/rss-p/tools/build-map.mjs` (same rolldown options as
   `apps/cli/build.ts` plus sourcemaps), not `apps/cli/build.ts` itself.

## 7. Lead: docs

Add to `plans/17-verification-debt.md` (or the rss follow-up list): "Lazy plugin activation: measured not worth it
(2026-11-25, .tmp/plans/lazy-plugins.md §1): ≈ −1 MB per plugin, upper bound −10 MB with contracts gone, first turn loads
the rest; do not retry without a new reason. Lever instead: mcp idle heap (−18 MB when off)."
