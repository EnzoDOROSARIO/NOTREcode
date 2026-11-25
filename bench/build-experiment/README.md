# Build experiment: sources vs bundles vs per-package builds

Does a build step make maocode start faster, and are per-package builds or turbo worth adding? Write-up and
recommendation: [plans/20-build.md](../../plans/20-build.md). This directory holds the scripts and the raw numbers.

```sh
node bench/build-experiment/build.ts                # every variant into dist/ (gitignored), with build times
node bench/build-experiment/measure.ts --runs 10 --hyperfine "$(command -v hyperfine)"
node bench/build-experiment/measure.ts --only cpu   # cli | serve | tui | web | sdk | runtime | cpu
```

| File                                 | What                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.ts`                           | Builds the variants below with the CLI's pinned rolldown, appends build times to `dist/build-times.jsonl`                                         |
| `measure.ts`                         | hyperfine (`-N`, warmup 3) for commands that exit; spawn → ready line for servers; appends to `dist/results.jsonl` with `uptime` before and after |
| `entries/sdk-first-call.ts`          | `connectLocal()`, one `threads.list`, close; prints `firstCallMs` (time since process start)                                                      |
| `entries/sdk-first-call-bundled.mjs` | The same against `@maocode/sdk/bundled` (`node packages/sdk/build.ts` first)                                                                      |
| `entries/runtime-boot.ts`            | Imports `@maocode/runtime`, boots the local profile, prints `readyMs`                                                                             |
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

## Limitations

1. No idle-machine run: absolute wall times are upper bounds ([plans/17-verification-debt.md](../../plans/17-verification-debt.md)).
2. The per-package variants are proxies built from the CLI's module graph, not real tsdown builds of every package with
   rewritten `exports`; they load the same code in the same module shape.
3. The web dev server is measured to `READY` (transport + Vite listening), not to the first painted page; the Vite dep
   cache under `apps/web` stayed warm.
