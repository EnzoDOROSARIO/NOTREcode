# poc/startup — fast local CLI, zero services

Proves **P10** (one-command start, zero external services, very quick boot) against the [performance budgets](../../plans/03-harness.md#performance-budgets) (warm CLI < 50 ms, cold < 200 ms, idle RSS < 50 MB), and compares ways to compile and package the CLI.

## What it is

A minimal `mao` CLI ([src/cli.ts](src/cli.ts)) that boots the real kernel (`@maocode/kernel`, `makeKernel`) with one core plugin ([src/threads-plugin.ts](src/threads-plugin.ts)): `threads.list` and `threads.create`, stored in `node:sqlite` under `$MAO_HOME` (default `~/.maocode-poc`). No server, no daemon, no network.

1. `mao ops`: lists the operations in the kernel registry.
2. `mao threads list`: invokes `threads.list` through the kernel.
3. `mao op run <operationId> '<json>'`: looks the operation up in the registry, decodes the JSON with the operation's input Schema (`Schema.fromJsonString(operation.input)`), invokes it (or collects the stream for streaming kinds) and encodes the output with its output Schema. Invalid input and unknown operations fail with a `UsageError` that carries a recovery hint.

The SQLite database opens lazily on first use (`Effect.cached` inside the plugin scope), so `mao ops` never touches storage. The connection closes with the plugin's generation scope.

## How to run

```sh
node poc/startup/src/cli.ts ops                        # sources, Node type stripping
node poc/startup/src/cli.ts op run threads.create '{"title":"hello"}'
node poc/startup/bench/build.ts                        # dist/: rolldown bundles, compile-cache launcher, bun binaries (needs bun on PATH)
node poc/startup/bench/run.ts 30                       # hyperfine matrix -> bench/results.md (needs hyperfine)
MAO_PROFILE=1 node poc/startup/dist/mao.mjs threads list   # in-process breakdown on stderr
pnpm exec vitest run poc/startup
```

## Measurements

Machine: Apple M4 (10 cores), 24 GB, macOS (Darwin 27), Node v24.11.1, bun 1.4.2, hyperfine 2.0.0, effect 4.1.5, rolldown 1.3.3. **The machine was loaded** (load average 14–17 on 10 cores: other agents were running), so p95 values are inflated and medians carry a few ms of noise; compare variants within one table, not across tables.

Modes: **warm** = 3 warmup runs, caches filled. **cold** = V8 compile cache and SQLite database deleted before every run. **install** = cold plus a fresh copy of the artifact (new inode) before every run, i.e. the first run after installing or upgrading.

### Packaging variants (`node bench/run.ts 30`, 30 runs each, full table in [bench/results.md](bench/results.md))

| Variant                                                    | Artifact             | `threads list` warm median / p95 (ms) | cold median (ms) | install median (ms) | Peak RSS (MB) |
| ---------------------------------------------------------- | -------------------- | ------------------------------------: | ---------------: | ------------------: | ------------: |
| `node src/cli.ts` (type stripping)                         | sources              |                         434.6 / 799.0 |            323.8 |                   — |         125.5 |
| `node src/cli.ts` + `NODE_COMPILE_CACHE`                   | sources              |                         214.7 / 455.3 |            553.2 |                   — |          96.5 |
| `node dist/mao.mjs` (rolldown, minified)                   | 140 KiB `.mjs`       |                          57.3 / 122.9 |             58.0 |                58.4 |          51.9 |
| `node dist/mao-cached.mjs` (+ `module.enableCompileCache`) | 140 KiB + cache dir  |                           45.8 / 64.5 |             71.9 |                   — |          50.1 |
| `bun dist/mao.mjs` (bun runtime)                           | 140 KiB `.mjs` + bun |                           29.4 / 40.0 |             29.9 |                39.4 |          23.7 |
| `bun build --compile --minify`                             | 60.9 MB binary       |                           31.3 / 48.2 |             29.1 |               568.7 |          23.2 |
| `bun build --compile --minify --bytecode`                  | 63.1 MB binary       |                           20.6 / 28.0 |             21.6 |               560.2 |          23.4 |

`mao ops` numbers are within a few ms of `threads list` for every variant (see results.md).

### Compiled-to-native evaluation (hyperfine `-N`, 30 runs, warm, same loaded machine)

Inputs: `effect-hello` = [bench/probes/effect-hello.ts](bench/probes/effect-hello.ts) (Schema decode + `Effect.gen` + `runSync`) bundled by rolldown; `mao` = the full unminified CLI bundle (kernel + plugin + node:sqlite).

| Tool                                  | Program      | Builds?                                                         | Runs?                                                                                                                                   |   Median / p95 (ms) | Peak RSS (MB) | Binary  | Fresh-copy first run (ms) |
| ------------------------------------- | ------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------: | ------------: | ------- | ------------------------: |
| node (baseline)                       | effect-hello | —                                                               | yes                                                                                                                                     |         43.6 / 56.0 |          46.9 | —       |                         — |
| bun runtime                           | effect-hello | —                                                               | yes                                                                                                                                     |         24.8 / 28.9 |          16.3 | —       |                         — |
| scriptc 0.4.16 (`npx scriptc`)        | effect-hello | yes                                                             | yes                                                                                                                                     |         10.4 / 14.4 |           9.1 | 9.0 MB  |                     160.9 |
| perry 0.5.1665 (`npx @perryts/perry`) | effect-hello | yes (~20 s, LLVM)                                               | yes                                                                                                                                     |         25.0 / 27.5 |          29.3 | 21.2 MB |                         — |
| porffor alpha 25 (`npx porffor`)      | effect-hello | yes (3.6 s)                                                     | yes                                                                                                                                     |         11.5 / 14.8 |           4.5 | 2.3 MB  |                         — |
| node `dist/mao.mjs`                   | mao          | —                                                               | yes                                                                                                                                     |         46.9 / 54.0 |          52.8 | —       |                         — |
| bun `--compile --bytecode`            | mao          | yes                                                             | yes                                                                                                                                     |         23.2 / 27.7 |          26.3 | 63.1 MB |                     674.1 |
| **perry**                             | mao          | yes                                                             | **yes, all commands incl. node:sqlite**                                                                                                 |         30.0 / 33.4 |          35.6 | 28.0 MB |                     330.5 |
| porffor                               | mao          | yes (42 s; needs `libcrypto` + `libuv` via pkg-config from nix) | `ops` only: `node:sqlite` not implemented                                                                                               | 14.2 / 17.4 (`ops`) |           6.9 | 4.4 MB  |                     115.7 |
| scriptc                               | mao          | after 2 source edits                                            | no: rejects Effect's `var ClockImpl = class {…}` at runtime (SC1090), and `process.listeners` / empty-tuple destructuring at build time |                   — |             — | —       |                         — |

The "fresh-copy first run" column (hyperfine `--prepare 'cp …'`, 10 runs) shows macOS pays a one-time verification cost on the first exec of a new ad-hoc-signed binary, roughly proportional to binary size (63 MB bun → 674 ms, 28 MB perry → 331 ms, 9 MB scriptc → 161 ms, 4.4 MB porffor → 116 ms). Every later run is the warm number. This is paid once per install or upgrade, not per command.

### Where startup goes

Probes ([bench/probes](bench/probes)), warm, `node bench/run.ts 30` (loaded machine) and an earlier quieter 15-run hyperfine pass:

| Probe                                     | Median ms (30 runs, loaded) | Mean ms (15 runs, quieter) | Peak RSS (MB) |
| ----------------------------------------- | --------------------------: | -------------------------: | ------------: |
| empty `.ts` file (node floor)             |                        67.2 |                       48.8 |          66.4 |
| `import 'effect/Effect'`                  |                       125.7 |                       81.2 |          83.1 |
| `import 'effect'` (barrel)                |                       256.2 |                      185.5 |         115.5 |
| `import '@maocode/kernel'`                |                       247.7 |                      177.2 |         120.0 |
| import + build kernel with threads plugin |                       252.4 |                      189.6 |         121.8 |

In-process marks (`MAO_PROFILE=1`, median of 6 `threads list` runs, `performance.now()` since process start):

| Variant                    | Module load done | Kernel build | Command (incl. SQLite open + query) |
| -------------------------- | ---------------: | -----------: | ----------------------------------: |
| `node src/cli.ts`          |         160.1 ms |      1.67 ms |                             2.88 ms |
| `node dist/mao.mjs`        |          17.4 ms |      1.44 ms |                             2.83 ms |
| bun `--compile --bytecode` |           3.8 ms |      0.55 ms |                             2.04 ms |

Conclusions from these numbers:

1. **The kernel is not the problem.** Building a generation with one plugin costs 0.5–1.7 ms; the command itself 2–3 ms.
2. **Unbundled `effect` is the problem.** From sources, `import 'effect'` alone costs ~110–190 ms over the node floor (hundreds of ESM modules resolved, stripped and evaluated); the kernel imports the barrel, so it pays all of it. `import 'effect/Effect'` costs ~30–60 ms. `await import('effect')` measured in-process: 153 ms.
3. **Bundling removes it.** A tree-shaken 140 KiB rolldown bundle loads in ~17 ms; the remaining wall time is the runtime itself (node ≈ 40 ms, bun-compiled ≈ 15 ms).
4. `NODE_COMPILE_CACHE` helps sources (warm 435 → 215 ms) but cannot fix the module count; on the bundle, `module.enableCompileCache` gains ~10 ms warm and costs ~15 ms on the run that writes the cache.

### Against the budgets

| Budget           | node sources | node bundle (+compile cache)                    | bun `--compile --bytecode`         | perry                              |
| ---------------- | ------------ | ----------------------------------------------- | ---------------------------------- | ---------------------------------- |
| Warm < 50 ms     | ✗ 215–435    | ≈ 46–57, borderline                             | ✓ 21                               | ✓ 30                               |
| Cold < 200 ms    | ✗ 324–553    | ✓ 58–72                                         | ✓ 22 (560 first run after install) | ✓ 30 (331 first run after install) |
| Idle RSS < 50 MB | ✗ 96–126     | ≈ 50–53, borderline (node floor alone is 41–47) | ✓ 23                               | ✓ 36                               |
| Services         | 0            | 0                                               | 0                                  | 0                                  |

## Recommendation

1. **Never run the CLI from sources outside development.** It misses every budget, purely from module loading.
2. **Default distribution: rolldown bundle on Node with `module.enableCompileCache`.** Portable, no extra runtime, keeps `node:sqlite` and full Node semantics; ~46 ms warm, ~60–70 ms cold, ~50 MB RSS. It sits on the warm and RSS budgets: Node's own floor is ~40 ms and ~45 MB on this machine, so Node cannot get much under them.
3. **Release binary: `bun build --compile --minify --bytecode --format=esm`.** The only option that clears every budget comfortably today (~21 ms, ~23 MB) and runs the unchanged CLI including `node:sqlite`. Cost: 63 MB binary and ~0.6 s on the very first exec after install.
4. **Perry: `CANDIDATE`, watch.** It compiled and ran the whole Effect kernel CLI with `node:sqlite` unmodified (30 ms, 36 MB, 28 MB binary), which is remarkable, but it is an AOT reimplementation of JS semantics: Effect's fiber runtime, generators and `Schema` would need a conformance suite before trusting it with durable runs, and builds take ~20 s+ of LLVM.
5. **Porffor and scriptc: not viable for the kernel today.** Both run a tiny Effect program in ~10 ms with < 10 MB RSS, but porffor lacks `node:sqlite` and scriptc rejects Effect's own class expressions. Re-evaluate if the CLI ever needs a sub-15 ms path.

## DX notes

1. `bun build --compile --bytecode` defaults to CJS and rejects top-level await; pass `--format=esm`.
2. bun 1.4.2 implements `node:sqlite`, so one storage plugin serves Node and bun.
3. `node:sqlite` prints an `ExperimentalWarning` on every Node 24 call; the CLI filters that one warning ([src/cli.ts](src/cli.ts)).
4. hyperfine 2.0 changed its JSON export (`results[].measurements[].time_wall_clock.value`); [bench/run.ts](bench/run.ts) decodes it with a Schema.
5. On this machine `node -e 0` takes ~285 ms while `node empty.mjs` takes ~40 ms (`--no-experimental-strip-types` does not change it); cause not investigated, so the floor probe uses an empty file.
6. The user environment sets `NODE_COMPILE_CACHE`; the bench unsets it except for the variants that measure it.
7. porffor needs `libcrypto` and `libuv` via pkg-config for programs that touch Node builtins: `PKG_CONFIG_PATH=$(nix build nixpkgs#openssl.dev --print-out-paths)/lib/pkgconfig:… nix shell nixpkgs#pkg-config`.
8. Registry-erased operations (`AnyOperation`) are not assignable to `OperationDef<…, UnaryKind>` under `exactOptionalPropertyTypes`, even after checking `kind`; [src/commands.ts](src/commands.ts) adds local type guards, and the invoke error type erases to `unknown`.

## Limitations

1. One plugin, two operations. A real profile with dozens of plugins grows bundle evaluation time; lazy plugin activation and per-command code splitting are untested here.
2. Measurements ran on a heavily loaded machine (load average 14–17); medians are indicative, p95 is pessimistic. No idle-machine rerun.
3. "Idle RSS" is peak RSS of a one-shot command, not a long-running idle process.
4. True cold start (OS page cache dropped with `purge`) was not measured: it needs sudo. "cold" here means no V8 compile cache and no database.
5. AOT compilers were tried only on bundled JS, not TypeScript sources; scriptc may do better with typed sources. No correctness suite was run against perry/porffor beyond the CLI output.
6. `mao op run` on streaming operations is implemented but untested (the plugin has no streaming operation).

## Recommended kernel and plan changes

1. **Kernel: import Effect from subpaths** (`effect/Effect`, `effect/Schema`, …) instead of the `effect` barrel. Matters only unbundled (dev, tests, plugin authors running sources) but there it is the single largest startup cost (~100 ms by the probes above). Unverified for the kernel itself: the probe compared `effect/Effect` with the barrel, not a rewritten kernel.
2. **Kernel: a boundary entry point that invokes by id with unknown input**, e.g. `kernel.invokeEncoded(id, json)` that decodes with `operation.input`, picks `invoke`/`stream` by kind and encodes with `operation.output`. Every boundary (CLI, MCP, RPC, federation peers) needs exactly this; doing it outside the kernel forces type guards and loses the error type ([src/commands.ts](src/commands.ts)).
3. **Kernel: export kind guards** (`isUnaryOperation`, `isStreamingOperation`) that narrow `AnyOperation`, until (2) exists.
4. **Plan 03: record the packaging decision** — bundle for every non-dev run (`DECIDED` candidate), Node bundle as default, bun `--compile --bytecode` as release binary, Perry as `CANDIDATE`. Name the reference hardware (Apple M4 here) and note that Node's own floor (~40 ms, ~45 MB) leaves no headroom under the warm and RSS budgets on Node.
5. **Plugin guideline: acquire resources lazily inside `setup`** (as the threads plugin does with `Effect.cached`), so commands that never touch a capability never pay for it; the plan's "lazy plugin activation" then has a concrete pattern.
