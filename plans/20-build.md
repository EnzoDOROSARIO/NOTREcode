# Build step: bundles, per-package builds, turbo

The question (user, 2026-11-25): would bundling with rolldown make modules load faster and smaller, so that a build
step, and then turbo, pays for itself? This plan holds the measurements, the recommendation and what shipped. Scripts
and raw numbers: [bench/build-experiment/](../bench/build-experiment/README.md).

## Status

| Item                                                               | Status      | Note                                                                                                           |
| ------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------- |
| Whole-program rolldown bundles for shipped entries                 | `PREFERRED` | Already the case for `mao` (and so `mao serve`, `mao tui`); [03-harness.md](03-harness.md#performance-budgets) |
| `@maocode/sdk/bundled`, a self-contained Node bundle of the SDK    | `CANDIDATE` | Built and tested here, opt-in; the user accepts or drops it                                                    |
| Bun binary compiled from the rolldown bundle, not from the sources | done        | Bug fix: the binary crashed on `mao serve`                                                                     |
| Per-package `dist/` builds (tsdown or rolldown, per package)       | `CANDIDATE` | Recommendation: reject (below)                                                                                 |
| turbo                                                              | `CANDIDATE` | Recommendation: reject; not tried, because per-package builds did not win                                      |
| `NODE_COMPILE_CACHE` for the Node bundle                           | `CANDIDATE` | Recommendation: skip; no measurable gain                                                                       |
| Bundling the web dev server (`apps/web/src/dev.ts`)                | `OPEN`      | Fewer instructions likely; apps/web belongs to the web work, so only measured here                             |

## How it was measured

Apple M4 (10 cores), Node 24.11.1, hyperfine 2.0.0, Bun 1.4.2, 2026-11-25. Load average **63–101** in every run
(other agents' test suites), so wall time swings 2–10× between runs of the same command. hyperfine 2 also records CPU
time (user + system) and retired instructions per run, which barely move with load: variants are compared on
**instructions** (millions, median of 10 runs), with CPU-time medians and wall minimums as a sanity check. Servers that
never exit (`mao serve`, the web dev server) only have spawn → ready-line wall time, 10 runs after one warmup.

`node bench/build-experiment/build.ts && node bench/build-experiment/measure.ts --runs 10 --hyperfine "$(command -v hyperfine)"`
reproduces every row; the raw rows are in `bench/build-experiment/results-2026-11-25.jsonl`.

## Numbers

### `mao` commands (hyperfine `-N`, warmup 3, 10 runs): instructions (M) · CPU median · wall min

| Variant                                    | `mao --version`         | `mao ops`                | `mao threads list`         |
| ------------------------------------------ | ----------------------- | ------------------------ | -------------------------- |
| sources (`node apps/cli/src/main.ts`)      | 4 887 · 989 ms · 5.4 s  | 5 637 · 959 ms · 1.0 s   | 10 178 · 2 396 ms · 11.6 s |
| sources + compile cache                    | 4 927 · 887 ms · 826 ms | 5 898 · 1 123 ms · 1.6 s | 10 172 · 2 264 ms · 8.1 s  |
| **rolldown bundle** (shipped)              | **687 · 108 · 129 ms**  | **1 345 · 225 · 254 ms** | **2 391 · 463 · 1 508 ms** |
| bundle + compile cache                     | 691 · 117 · 176 ms      | 1 356 · 238 · 219 ms     | 2 387 · 463 · 637 ms       |
| per-module JS (unbundled per-package dist) | 1 332 · 237 · 246 ms    | 2 136 · 391 · 545 ms     | 4 250 · 858 · 3 414 ms     |
| per-package chunks (bundled per-package)   | 1 295 · 211 · 261 ms    | 1 438 · 214 · 175 ms     | 2 751 · 510 · 643 ms       |
| Bun bytecode binary (default install)      | 513 · 98 · 100 ms       | 981 · 217 · 536 ms       | 1 653 · 397 · 617 ms       |

### Other shipped entries

| Entry (what is timed)                                 | Sources                                     | Whole-program bundle                                          | Bundle + compile cache     | Other                                                                |
| ----------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `mao serve --port 0` → URL line (wall median / min)   | 2 476 / 1 197 ms                            | 367 / 241 ms                                                  | 321 / 254 ms               | Bun binary 160 / 117 ms (after the fix below; it crashed before)     |
| TUI `--measure` to exit (instructions · CPU)          | 7 089 M · 1 306 ms                          | 1 009 M · 168 ms                                              | 1 009 M · 167 ms           |                                                                      |
| TUI first frame (its own clock, median / min)         | 1 858 / 282 ms                              | 149 / 74 ms                                                   | 126 / 55 ms                |                                                                      |
| SDK `connectLocal()` first call + close (instr · CPU) | 8 563–8 901 M · 1 774–1 805 ms              | 1 850–1 869 M · 365–394 ms                                    | 1 860–1 874 M · 309–377 ms | workspace bundled, `effect` external: 6 494–7 554 M · 1 481–1 535 ms |
| SDK first call (its own clock, median / min)          | 8 300 / 4 101 ms                            | 746 / 552 ms                                                  | 625 / 329 ms               |                                                                      |
| Bare runtime boot, local profile (instr · CPU)        | 6 607–6 737 M · 1 108–1 220 ms              | 1 497–1 512 M · 262–300 ms                                    | 1 501–1 507 M · 276–303 ms |                                                                      |
| Web dev server → `READY` (wall median / min)          | 7 144 / 3 590 ms; 8 663 / 5 116 ms (2 runs) | 3 786 / 1 490 ms (workspace bundled, `node_modules` external) |                            | Vite dep cache warm; not the first paint                             |

### Build and check times

| Step                                                                      | Time                                            |
| ------------------------------------------------------------------------- | ----------------------------------------------- |
| CLI rolldown bundle (`apps/cli/build.ts --no-binaries`)                   | 1.1 s                                           |
| CLI bundle + Bun bytecode binary                                          | 4.7–8.9 s                                       |
| TUI / SDK / runtime fixture bundles                                       | 0.37 / 0.42 / 0.38 s                            |
| 60 per-package JS builds (every `exports` entry, deps external, no .d.ts) | 0.37 s sequential, 0.09 s concurrency 10        |
| `pnpm run typecheck` (tsrs `--fast`, whole repo)                          | 20–36 s wall, 10.3–10.5 s CPU                   |
| vitest, unit project, kernel + runtime + sdk (22 files)                   | 20.7 s: tests 62 %, import 28 %, transform 10 % |

Sizes: CLI bundle 4.2 MB on disk (a 1 KB entry plus 186 chunks); Bun binary 82 MiB; per-module JS 12 MB (unminified);
`@maocode/sdk/bundled` 2.7 MB (502 KiB entry plus 115 chunks).

## What the numbers say

1. **Bundling is the whole win, and it is already shipped.** A rolldown bundle retires 3.5–7× fewer instructions than the
   sources on every entry (`--version` 4 887 → 687 M, `threads list` 10 178 → 2 391 M, the SDK's first call 8 563 → 1 850 M).
   Type stripping is not the cost: the per-module variant (same graph, already JS) still retires 2–1.8× more than the
   bundle. The cost is module count, and most of it is Effect: the SDK bundled with `effect` left as an import keeps
   6 494–7 554 M of the 8 563–8 901 M. Tree-shaking Effect into chunks is what pays.
2. **Per-package builds add nothing on top of a whole-program bundle, and lose laziness.** One chunk per package
   (what per-package bundled `dist/` loads) retires 1.9× the bundle's instructions on `--version` (1 295 vs 687 M) and
   15 % more on `threads list`: a command that needs one export of a package now evaluates all of it. Unbundled
   per-package output (tsdown `unbundle`) is worse everywhere (1.6–1.9×). Their only gain is for code run from sources,
   which is development, where they cost a build or watcher before every run.
3. **Compile cache: no gain.** The V8 cache is accepted (`NODE_DEBUG_NATIVE=COMPILE_CACHE` logs every chunk as accepted),
   but instructions do not move (687 → 691 M, 2 391 → 2 387 M): minified chunks are lazily compiled, so the cache only
   covers top-level code. Not worth a `node:module` exception at the entry.
4. **The Bun binary was broken for `mao serve`.** `bun build --compile` of the TypeScript sources (1 280 modules) emitted
   references to bindings it had dropped: `mao serve` died with `ReferenceError: nEt is not defined` (minified;
   `ws is not defined` without `--minify`), in today's build and yesterday's `apps/cli/dist`. `--version`, `ops` and
   `threads list` worked, which is why the LKG gate (boots, ops, storage) never saw it. Bun compiling rolldown's output
   (186 modules) serves.

## Recommendation

1. **Per-package builds: reject.** No startup gain over the whole-program bundles that ship (they lose code-splitting
   laziness), and they would cost: a build or watcher before `node <file>.ts` works, stale `dist/` bugs, `.d.ts` emit
   that `tsrs --fast` does not do (no `isolatedDeclarations`; every exported Effect type is inferred), and two module
   identities for every workspace package once a plugin file imports one from sources. Vitest's ceiling is its
   transform share (10 % of a 20.7 s slice); typecheck checks the same sources either way.
2. **Turbo: reject for now.** It caches task outputs per package; with no per-package build there is nothing to cache
   but typecheck, lint and vitest, which already run once from the root, and a cache key for them is the whole repo.
   Revisit if per-package builds become necessary (publishing to npm).
3. **Hot reload: unaffected by bundling, hurt by per-package builds.** Plugin files load as sources in every mode (the
   bundled `mao serve` imports `*.plugin.ts` through the plugin host), and a reload re-imports only the plugin file. With
   per-package `dist/`, editing a workspace package that a plugin imports would need a rebuild, and the ESM cache never
   drops the old `dist/` module, so a restart. (Reasoned from the module graph, not timed.)
4. **Bundle every shipped entry; keep sources for development.** Done for `mao` (including `serve` and `tui`) and now
   for the SDK's local mode (opt-in). The web dev server is the remaining source-run entry: the workspace-only bundle
   reached `READY` in 1.5 s against 3.6–5.1 s (wall minimums, loaded machine); it is a dev tool, so the recommendation
   is to leave it on sources unless its cold start becomes a complaint.

## What shipped

1. `apps/cli/build.ts`: Bun compiles `dist/mao.mjs` (rolldown's output) instead of `src/main.ts`.
   `apps/cli/test/bundle-serve.system.test.ts` builds into its own directory and asserts that `mao serve --port 0` prints
   its URL from the Node bundle and from the Bun binary; with the old input it fails (`×`, the binary prints the
   `ReferenceError` and no URL).
2. `@maocode/sdk/bundled`: `packages/sdk/build.ts` (`pnpm --filter @maocode/sdk run build`) writes `dist/index.mjs`, a
   self-contained bundle of `src/bundled.ts` (the Promise API: `connectLocal`, `connect`, `errorHint`, the error
   classes). Effect is inside, so its `connectLocal` takes no Effect values (`platform`, `plugins`, `builtins`); Effect
   programs keep importing `@maocode/sdk`. `packages/sdk/test/bundle.system.test.ts` builds it, asserts no chunk
   imports `effect`, `@effect/*` or `@maocode/*`, and runs a script from a temp directory with no `node_modules` that
   creates and lists a thread. Leaving `effect` external makes it fail (365 `effect` imports).
3. `bench/build-experiment/`: the build and measurement scripts and the raw results.

## Open

1. An idle-machine run, for absolute wall times against the 50 ms / 200 ms budgets
   ([17-verification-debt.md](17-verification-debt.md) T13).
2. The Bun bundler bug is not reduced to a minimal repro or reported upstream ([upstream-issues.md](upstream-issues.md)).
