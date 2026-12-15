# Lazy built-ins: load a built-in on first use (2026-12-08)

Owner: "maybe we shouldn't start with that many plugins". Golden rule 10: unused features cost nothing at startup.
Every `notre` mutation, every hand-written command that is not a query, `notre serve`, the TUI and the REPL boot all 64
enabled built-ins; only a bundled one-shot query narrows ([03-harness](../03-harness.md) "Lazy boot",
`apps/cli/src/exposed/narrow.ts`). This plan defers a built-in's import **and** setup until the first plan that needs
it. Status: `REJECTED` (owner, 2026-12-08: not worth it — the import saves 0.5–0.7 s for only 7 of 50 packages);
the earlier "lazy plugin activation" row in
[dropped/architecture](../dropped/architecture.md) was rejected on 2026-11-25 for a too-small win. That measurement
deferred **setup** only, which this one confirms is small (≤ 130 ms); deferring the **import** is the larger part
(≈ 0.5–0.7 s), so the owner's request reopened it with new numbers; the owner rejected the result, so nothing here is
promoted and the measurements stay as the record of why.

## 1. Where a full boot spends its time (cachyos, 2026-12-08)

Host cachyos (12 cores, load average 30–35, shared), Node 24.11.1, bundle `node apps/cli/build.ts --no-binaries
--no-web`, fresh scratch `NOTRECODE_HOME` and empty project, manifest warmed first, `NOTRECODE_BOOT_TRACE=1`, medians of 3–5
runs. Script: [`verification/bench/lazy-builtins/measure.sh`](../../verification/bench/lazy-builtins/measure.sh). New trace row: `plugin resolve
<entry>` (one per built-in entry: config decode + the entry's dynamic import; resolution is serial, so a row is that
entry's own time, but an entry that first pulls a shared chunk pays it).

| Command (boot) | Wall, ms | `plugin resolution` | `plugin setups` | `registry build` | `DB open` | `pre-runtime` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `config set approvals.mode ask` (full, 64 entries, 72 plugins) | 1 243–8 159 (p50 4 312) | 519 | 131 | 27 | 18 | 207 |
| `status` (full) | 1 431–1 707 | 428 | 92 | 28 | 11 | 186 |
| `threads list --json` (narrowed: 4 entries) | 761–1 094 | 59 | 33 | 7 | 8 | 209 |
| `config get --json` (narrowed: 3 entries) | 1 555–1 979 | 70 | 28 | 5 | 13 | 257 |

So a full boot pays ≈ 0.5–0.7 s more than a narrowed one, ~80% of it in **importing** entries and ~20% in setups.

### `config get`, `config set`, `status`: no single cause (follow-up, same day)

The first pass suggested `config get` spent ≈ 1.2 s in its own command. It does not: eight back-to-back runs on one
home at load 18–24 took 643–3 205 ms for the same command (`command dispatch` 447–2 368 ms), so that number was host
contention. A CPU profile of a steady run (unmangled bundle, `node --cpu-prof`, 842 ms sampled) has no hotspot: module
compile 225 ms (`compileSourceTextModule`; the bundle runs without Node's compile cache by the 2026-11-27 decision in
`apps/cli/bench/perf-2026-11-27.md`, "What did not ship" §1, measured there at −7…−12% instructions), the Effect
runtime 247 ms self, the settings registry 60–80 ms (`jsonSchemaOf` over every built-in's config Schema, 51 ms; built
once per process, and the listing needs it), the narrowed boot ≈ 90 ms, `pre-runtime` 160–290 ms.

`config set` is a full boot. A write that changes a value also applies it live in the same one-shot process: the
trace shows 128 resolve and 144 setup rows instead of 64 / 72 (`packages/runtime/src/profiles.ts` `applyConfig`, called
by `config.set`'s `applyLive`). The second pass costs setups 21–36 ms + registry 17–23 ms with imports already cached;
changed against unchanged writes measured 1 123 vs 1 130 ms, inside the noise, and the apply is what reports a plugin
set the new value breaks, so it stays. The first full boot of a fresh home costs 3.3–5.3 s (every plugin's tables are
created once). `status` (full boot) 1.4–2.5 s. Lazy built-ins are the lever for all three; `config get` is the wrong
benchmark for them (narrowed already), so slices report `config set` and `status` beside it.

Top 20, `config set` (full boot), median ms of 5 runs:

| Entry | resolve | | Plugin | setup |
| --- | ---: | --- | --- | ---: |
| plugin-manager | 30.0 | | triggers | 11.6 |
| inbox | 21.2 | | artifacts | 9.2 |
| threads | 17.3 | | plugin-manager | 7.9 |
| decide | 13.3 | | agent-loop | 6.1 |
| agent-toolkit | 12.4 | | runs | 5.8 |
| artifacts | 12.0 | | members | 5.2 |
| members | 10.9 | | compositions | 4.2 |
| runs | 10.5 | | web-auth | 3.8 |
| triggers | 9.4 | | threads | 3.5 |
| reviews | 8.7 | | inbox | 3.2 |
| config | 8.5 | | web-tools | 3.1 |
| mcp | 7.1 | | secret-stores | 2.9 |
| agents | 5.9 | | plans | 2.2 |
| web-tools | 5.7 | | goals | 2.2 |
| docklayout | 5.5 | | skills | 2.1 |
| host-open | 5.2 | | mcp | 1.8 |
| compositions | 5.0 | | presence | 1.7 |
| goals | 4.6 | | models | 1.6 |
| self-improve | 4.2 | | server-clients | 1.5 |
| doctor | 4.1 | | secrets | 1.5 |

Sum of the 64 resolve rows 293 ms, of the 72 setup rows 112 ms (medians; the phase rows above are wider because the
first entries also pay shared chunks). What setups do eagerly, by reading the top ones: create tables / run migrations
(artifacts, members, inbox, runs, threads), fork long-lived fibers (triggers' scheduler, inbox and thread-notify
watchers, keep-awake, host-monitor), subscribe to the event bus, register `contributeEach` cross-cutting contributions
(43 plugin packages use it), or only return contributions. 50 plugin packages fork a fiber somewhere in `src/`.

Unmeasured: m1-perso (its lander was running `l-r92-*` during this pass); memory; `notre serve` / TUI start.

## 2. Design

A built-in entry declares `activation: 'lazy'` (data, default `'eager'`). With the installation setting
`boot.lazyBuiltins` on (default off), the runtime does not import a lazy entry at boot: it hands the kernel a
**deferred plugin** built from a generated table, and the kernel loads it the first time a plan needs it.

1. **Generated table** `packages/runtime/src/builtin-surface.gen.ts` (tooling: `node --run regen`, `--check` fails when
   stale), from one eager default-profile boot: per lazy entry, per plugin it loads: `id`, `version`, `defines` (its
   operation ids), `touches` (operation ids it contributes to, any phase — admit, prepare, around, impl, finalize,
   observe — including UI slot contributions, which are contributions to `ui.contributions`), `each` (whether it
   returned a `contributeEach`). An entry whose plugin uses `contributeEach` or whose setup must run at boot stays
   eager: the generator refuses `activation: 'lazy'` on it with the reason.
2. **Kernel contract** (no domain concept; `packages/kernel/src/plugin.ts`): `DeferredPlugin = { id, version, defines,
   touches, load: Effect<ReadonlyArray<Plugin<R>>> }`, accepted by `makeKernel` and `reload` beside plain plugins.
   `buildGeneration` records it in `generation.deferred` (operation id → deferred plugins that define or touch it) and
   counts its `id@version` in the generation identity from the declaration, so pins do not change when it loads.
3. **Load on first need**, once per generation: `invoke` / `stream` / encoded calls / `explain` / `lookup` check the
   plan caches first (fast path unchanged: an invariant plan hit never looks at `deferred`); on a miss, if
   `generation.deferred` names the operation, the kernel runs every such deferred plugin's `load` + `setup` in the
   generation's own scope (one `Deferred` per plugin, so concurrent first calls share one setup), registers its
   operations and contributions, re-runs every **eager** `contributeEach.select` over the newly defined operations,
   validates the touched operations (`validate`: duplicate impl, unknown before/after, bands) and only then compiles.
   An operation no table names (a hot plugin's) loads nothing.
4. **Guards on the first call**: because loading happens before compile, a lazy plugin's `admit`/`prepare`/`around`
   on another plugin's operation is in the first plan of that operation, and an eager cross-cutting guard
   (approvals, budgets, observability) is in the first plan of a lazy operation. Pinned runs: guards come from the
   current generation, so a pinned call ensures the touching deferred plugins of **both** its pinned and the current
   generation.
5. **Failure is closed**: a lazy setup that fails (or a validation error it introduces) fails the call with a typed
   `DeferredSetupFailed { plugin, cause, hint }` and records the diagnostic; the plugin is marked failed for that
   generation and later calls fail the same way (no unguarded retry). Eager behaviour (exclude and boot on) is kept
   for eager plugins.
6. **Hot reload, make-before-break**: `reload`/`refresh` build the next generation with the same deferred
   descriptors (unloaded), validate the eager part, swap, drain the old one as today. A deferred plugin's setup failing
   after the swap counts as a defect for the probation window (`plugins.probation`), so the automatic revert still
   applies. Old generations retained for pins load their own deferred plugins into their own scopes.
7. **Listing** (`ops list`, `tools.list`, MCP `tools/list`, the palette, `kernel.explain` without an operation): needs
   every Schema, so it loads every deferred plugin (once). A long-lived server pays it on the first listing, a one-shot
   mutation never does. A later slice may serve listings from the table's JSON Schemas.
8. **One concern, one system** (golden rule 15): once lazy built-ins are on by default, the query narrowing in
   `apps/cli/src/exposed/narrow.ts`, its `builtins` manifest field and `watched-kernel.ts` are deleted: a lazy boot
   serves the query without a rerun path.

## 3. Kernel rules checked

| Rule | Holds because |
| --- | --- |
| Order is declared (bands, before/after) | Contributions keep their specs; the touched operation is compiled only after every plugin that touches it is set up, so plan order is the same as an eager boot's. |
| Observers, guards (admit/prepare/around) apply on the first call | §2.3–2.4: load before compile, both directions (lazy guard on eager op, eager `contributeEach` guard on lazy op). |
| Hot reload is make-before-break | §2.6: the next generation is built and validated before the swap; deferred plugins load into the generation that serves the call. |
| Pins | Identity from declarations (§2.2); a pinned call loads into its own generation, guards from current. |
| Fast path stays fast | The check runs only on a plan-cache miss; a loaded or eager operation compiles exactly as today. |
| Any plugin off (golden rule 1) | A disabled entry is neither eager nor deferred: unchanged. |

## 4. Risks

1. **Background work silently stops.** A setup that forks a scheduler or subscribes to the bus does nothing until
   first use. Mitigation: `activation` defaults to eager, lazy is declared per entry after reading its setup; the
   generator refuses `each`; a test per lazy entry that its setup forks nothing (scope finalizers counted at setup).
2. **Validation moves later.** A conflict between a lazy plugin and another appears at first call, not at boot.
   Mitigation: the generator boots everything eagerly and fails `regen --check` on any resolution error, so the
   default profile is validated in CI; user profiles meet it at first call with a typed error and a hint.
3. **Stale table.** A plugin edit that adds a contribution without regenerating: the generated test (`regen --check`)
   fails in the landing; at runtime a loaded plugin whose contributions touch an operation its row does not list
   logs a diagnostic and is treated as eager from then on.
4. **First-call latency** moves from boot to the first call of each lazy entry (≈ its resolve + setup, 5–40 ms).
5. **Listing loads everything** (§2.7): a server's first `tools/list` costs the deferred share once.
6. **Generation identity change**: plugins counted from declarations, so an admit-only plugin now enters
   `pluginKeys`; pinned runs from before the switch drift once (pre-release, acceptable).
7. **Benchmark choice**: `notre config get` is already narrowed; slices report it plus a full-boot mutation
   (`config set`) and `status`.
8. **Noise**: on cachyos at load 18–35 one command varies 3–5× in wall time; compare boot-trace rows and medians of
   interleaved repeats, never single wall times.

## 5. Slices

| # | Slice | Proof |
| --- | --- | --- |
| 1 | Kernel: `DeferredPlugin` in `makeKernel`/`reload`, load-on-miss, once, guards both ways, fail-closed, identity from declarations. No runtime use. | `packages/kernel/test/deferred-plugin.test.ts`: first call runs setup once (also two concurrent first calls); a lazy plugin's `admit` on an eager op refuses the first call; an eager `contributeEach` guard applies to a lazy op's first call; reload keeps it deferred and drains; a failing setup fails the call typed; an invariant-cache hit never loads. |
| 2 | Runtime: `boot.lazyBuiltins` setting (off), `activation: 'lazy'` on entries, `builtin-surface.gen.ts` generator + `regen --check`, `resolveBuiltins` hands lazy entries to the kernel as deferred. First entries: the top resolve rows that only register (decide, reviews, agent-toolkit, artifacts, web-tools, docklayout, host-open, doctor, self-improve, goals — each read first). | runtime test: with the setting on, a full boot imports none of them, `reviews.*` loads `reviews` once and its guards apply; bench before/after (§1 commands) in the commit body. |
| 3 | More entries, one family at a time, each with its setup read and the no-fork test. | `verification/bench/lazy-builtins/measure.sh` per family. |
| 4 | Listings from the table's JSON Schemas instead of loading everything. | MCP `tools/list` on a fresh server loads nothing. |
| 5 | Default on; delete `narrow.ts`, the manifest's `builtins` field and `watched-kernel.ts`. | `narrow-boot.system.test.ts` rewritten against lazy boot; `node --run obvious:check`. |

Resume here: slice 1.
