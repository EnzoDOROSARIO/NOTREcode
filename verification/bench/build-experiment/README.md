# Build experiment: sources vs bundles vs per-package builds

Does a build step make notrecode start faster, and are per-package builds or turbo worth adding? Write-up and
recommendation: [plans/20-build.md](../../../plans/20-build.md). This directory holds the scripts and the raw numbers.

```sh
node verification/bench/build-experiment/build.ts                # every variant into dist/ (gitignored), with build times
node verification/bench/build-experiment/measure.ts --runs 10 --hyperfine "$(command -v hyperfine)"
node verification/bench/build-experiment/measure.ts --only cpu   # cli | serve | tui | web | sdk | runtime | cpu
```

| File                                 | What                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.ts`                           | Builds the variants below with the CLI's pinned rolldown, appends build times to `dist/build-times.jsonl`                                         |
| `measure.ts`                         | hyperfine (`-N`, warmup 3) for commands that exit; spawn → ready line for servers; appends to `dist/results.jsonl` with `uptime` before and after |
| `entries/sdk-first-call.ts`          | `connectLocal()`, one `threads.list`, close; prints `firstCallMs` (time since process start)                                                      |
| `entries/sdk-first-call-bundled.mjs` | The same against `@notrecode/sdk/bundled` (`node packages/sdk/build.ts` first)                                                                    |
| `entries/runtime-boot.ts`            | Imports `@notrecode/runtime`, boots the local profile, prints `readyMs`                                                                           |
| `results-2026-11-25.jsonl`           | The raw results behind the plan's table (60 rows)                                                                                                 |
| `build-times-2026-11-25.jsonl`       | The raw build times                                                                                                                               |

## Variants

1. `sources`: `node <entry>.ts`, Node 24 strips the types (what `pnpm` scripts and plugin files run).
2. `bundle`: rolldown whole-program bundle, minified, code-split (`apps/cli/build.ts` for the CLI).
3. `+ compile cache`: the same with `NODE_COMPILE_CACHE` (V8 code cache; the warmup fills it).
4. `per-module JS`: rolldown `preserveModules`, one JS file per source module: what per-package `dist/` builds in
   unbundled mode (tsdown `unbundle`) load. Sources minus type stripping.
5. `per-package chunks`: one chunk per workspace package and per dependency: what per-package bundled `dist/` builds load.
6. `bun bytecode binary`: `bun build --compile --bytecode` of the rolldown bundle (the default install).
7. `packages`: a JS build of each of the 60 workspace packages (every `exports` entry, dependencies external), to time
   what a per-package build step costs.

## Reading the numbers

The machine (Apple M4, 10 cores, Node 24.11.1, hyperfine 2.0.0, Bun 1.4.2) ran at load average 63–101 during every run,
so wall times swing 2–10× between runs of the same command. hyperfine 2 also reports CPU time (user + system) and
retired instructions per run; both barely move with load, so the plan compares variants on instructions and reads wall
minimums only as a sanity check. Variants run one after another, not interleaved, so a load spike can favor one of them.

## 2026-11-29 re-run: the variant build is broken, the shipped bundle is measured

`node verification/bench/build-experiment/build.ts` cannot build five of its seven CLI variants on this tree. Every variant that
bundles `node_modules` and externalizes only `bun:sqlite` (`cli-modules`, `cli-packages`, `tui`, `sdk`, `runtime`,
`web-dev`) now pulls in `plugins/carrier-iroh`'s native binding, and rolldown reads the prebuilt binary as source:

```
[UNLOADABLE_DEPENDENCY] Could not load node_modules/.pnpm/@number0+iroh-darwin-arm64@1.2.0/…/iroh.darwin-arm64.node
  ╭─[ node_modules/.pnpm/@number0+iroh@1.2.0/node_modules/@number0/iroh/index.js:215:33 ]
215 │  const binding = require('@number0/iroh-darwin-arm64')
    ╰─ stream did not contain valid UTF-8
```

Only the two variants that shell out to `apps/cli/build.ts` (`cli`, `cli-bundle-only`) build, because that build
externalizes native packages through `tooling/build-externals.ts`. The variant table and every `serve`/`tui`/`web`/`sdk`/
`runtime` row therefore cannot be regenerated until `external` in this directory's `build.ts` names the
`@number0/iroh*` platform packages (one line, same place `bun:sqlite` is named).

What did run, on the shipped Node bundle (`dist/cli-bundle-only/notre.mjs`) and the Bun bytecode binary
(`dist/cli/notre-bun-bytecode`), with the same recipe `measure.ts` uses for its `cli` entry: `hyperfine -N --warmup 3
--runs 20`, `/usr/bin/env` per variant, one home holding one thread, Apple M4 (10 cores), 16 GB, macOS 26.5.1, Node
v24.21.0, Bun 1.4.2, hyperfine 2.0.0, load average 70 → 92 during the run (other agents), so wall is an upper bound and
instructions are the claim.

| Command        | Variant             |  Wall median (min) | Instructions median |
| -------------- | ------------------- | -----------------: | ------------------: |
| `--version`    | sources             |   137.4 ms (104.2) |               819 M |
| `--version`    | sources + cache     |    112.1 ms (89.4) |               488 M |
| `--version`    | bundle              |     79.4 ms (67.6) |               474 M |
| `--version`    | bundle + cache      |     79.2 ms (67.6) |               473 M |
| `--version`    | bun bytecode binary |     54.6 ms (38.6) |               200 M |
| `ops`          | sources             |   790.2 ms (690.0) |              6743 M |
| `ops`          | sources + cache     |   534.1 ms (472.9) |              4365 M |
| `ops`          | bundle              |   338.8 ms (258.6) |              2725 M |
| `ops`          | bundle + cache      |   284.0 ms (217.9) |              2389 M |
| `ops`          | bun bytecode binary |    147.8 ms (98.6) |               913 M |
| `threads list` | sources             | 1416.3 ms (1084.3) |             11587 M |
| `threads list` | sources + cache     |  1087.1 ms (873.6) |              8298 M |
| `threads list` | bundle              |   317.3 ms (303.8) |              3252 M |
| `threads list` | bundle + cache      |   354.8 ms (266.5) |              2880 M |
| `threads list` | bun bytecode binary |   208.6 ms (156.4) |              1366 M |

Reading it, against the claim the plan's numbers made: the Node bundle retires **1.7–3.6×** fewer instructions than
sources here (`--version` 819 → 474 M, `ops` 6743 → 2725 M, `threads list` 11587 → 3252 M), not the 3.5–7× recorded on
2026-11-24 — the sources path got leaner in between (the lazy boot in `apps/cli/bench/lazy-boot`). The compiled Bun
bytecode binary is the one that keeps the factor: **4.1–8.5×** fewer than sources, and 2.4–3.0× fewer than the Node
bundle. `NODE_COMPILE_CACHE` still pays on sources (−35 % instructions on `ops`, −28 % on `threads list`) and barely on
the bundle (−12 %, −11 %, ±0 on `--version`), which is what the plan said it would do. Wall times move with the load
(the two `threads list` bundle rows invert: 317.3 against 354.8 ms for the same code plus a cache), so read them only as
upper bounds.

## 2026-11-30 re-run: the 3.5–7× factor does not reproduce on the Node bundle

`node verification/bench/build-experiment/build.ts` still cannot build five of its seven CLI variants. It stops on the same thing as
2026-11-29, `plugins/carrier-iroh`'s native binding read as source:

```
[UNLOADABLE_DEPENDENCY] Could not load node_modules/.pnpm/@number0+iroh-darwin-arm64@1.2.0/…/iroh.darwin-arm64.node
  ╭─[ node_modules/.pnpm/@number0+iroh@1.2.0/node_modules/@number0/iroh/index.js:215:33 ]
215 │         const binding = require('@number0/iroh-darwin-arm64')
    ╰─ stream did not contain valid UTF-8
```

The fix is the one line the section above names — `external` in this directory's `build.ts` listing the `@number0/iroh*`
platform packages beside `bun:sqlite` — and it belonged to another work order, so this run measured what builds:
`sources`, `sources` + `NODE_COMPILE_CACHE`, `dist/cli-bundle-only/notre.mjs` (the shipped Node bundle), the same with the
cache, and `dist/cli/notre-bun-bytecode`. Same recipe as `measure.ts`'s `cli` entry: `hyperfine -N --warmup 3 --runs 20` per
command, `/usr/bin/env` per variant, one home holding one thread, 20 runs per row. The rows are
[`results-2026-11-30.jsonl`](results-2026-11-30.jsonl).

Machine: Apple M1 Pro (10 cores, 16 GB), macOS 26.5.1, Node v24.21.0, Bun on PATH, hyperfine 2.x. Load average 25–33
during every row (other work on this Mac), so wall time is an upper bound and retired instructions are the claim.

| Command        | Variant             | Wall median (min) | Instructions median |
| -------------- | ------------------- | ----------------: | ------------------: |
| `--version`    | sources             |    95.6 ms (92.2) |               844 M |
| `--version`    | sources + cache     |    67.4 ms (64.4) |               503 M |
| `--version`    | bundle              |    78.4 ms (64.7) |               485 M |
| `--version`    | bundle + cache      |    86.4 ms (77.7) |               486 M |
| `--version`    | bun bytecode binary |    38.8 ms (34.0) |               208 M |
| `ops`          | sources             |  549.9 ms (492.6) |              5057 M |
| `ops`          | sources + cache     |  625.6 ms (516.2) |              4756 M |
| `ops`          | bundle              |  257.7 ms (242.6) |              2812 M |
| `ops`          | bundle + cache      |  230.2 ms (208.5) |              2371 M |
| `ops`          | bun bytecode binary |    79.4 ms (76.1) |               962 M |
| `threads list` | sources             |  901.5 ms (791.7) |              8587 M |
| `threads list` | sources + cache     | 1149.1 ms (726.7) |              8550 M |
| `threads list` | bundle              |  358.9 ms (326.7) |              3457 M |
| `threads list` | bundle + cache      |  276.8 ms (266.1) |              2982 M |
| `threads list` | bun bytecode binary |  172.6 ms (146.5) |              1433 M |

**Verdict on `plans/17` T13 ("bundles retire 3.5–7× fewer instructions than sources"): false for the Node bundle, true
only for the Bun binary.** The Node bundle retires **1.7–2.5×** fewer instructions than sources (`--version` 844 → 485 M,
`ops` 5057 → 2812 M, `threads list` 8587 → 3457 M): the same direction as the 2026-11-29 run (1.7–3.6×) and further from
the 3.5× the plan quotes, because the sources path keeps getting leaner. The compiled Bun bytecode binary lands inside the
band at **4.1–6.0×** fewer than sources and 2.3–2.9× fewer than the Node bundle. `NODE_COMPILE_CACHE` still pays on
sources at `--version` (−40 % instructions) but not at `threads list` (−0.4 %), and on the bundle only for the two commands
that load storage (−16 %, −14 %) — never at `--version` (+0.3 %, +1.5 ms). Per-package builds are unmeasured: `cli-modules`
and `cli-packages` are two of the variants that do not build. Three wall rows invert against their instruction counts
(`sources` + cache slower than `sources` at `ops`, `threads list` sources + cache 1149.1 against 901.5 ms), which is the
load talking; read wall only as an upper bound, as the limitation below already says.

## Limitations

1. No idle-machine run: absolute wall times are upper bounds ([plans/17-verification-debt.md](../../../plans/17-verification-debt.md)).
2. The per-package variants are proxies built from the CLI's module graph, not real tsdown builds of every package with
   rewritten `exports`; they load the same code in the same module shape.
3. The web dev server is measured to `READY` (transport + Vite listening), not to the first painted page; the Vite dep
   cache under `apps/web` stayed warm.
4. The 2026-11-29 run above has bundle rows only: the per-module, per-package, TUI, web, SDK and runtime variants did not
   build (see that section), so nothing in this directory's numbers was refreshed for them.
