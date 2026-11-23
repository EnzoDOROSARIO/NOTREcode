# poc/startup — fast local CLI, zero services

Proves **P10** (one-command start, zero external services, very quick boot) against the [performance budgets](../../plans/03-harness.md#performance-budgets) (warm CLI < 50 ms, cold < 200 ms, idle RSS < 50 MB), and compares ways to compile and package the CLI.

## What it is

A minimal `mao` CLI ([src/main.ts](src/main.ts), entry points [src/cli.ts](src/cli.ts) for Node and [src/cli-bun.ts](src/cli-bun.ts) for bun) that boots the real kernel (`@maocode/kernel`, `makeKernel`) with one core plugin ([src/threads-plugin.ts](src/threads-plugin.ts)): `threads.list` and `threads.create`, stored in SQLite through `effect/sql` under `$MAO_HOME` (default `~/.maocode-poc`). No server, no daemon, no network.

1. `mao ops`: lists the operations in the kernel registry.
2. `mao threads list`: invokes `threads.list` through the kernel.
3. `mao op run <operationId> '<json>'`: looks the operation up in the registry, decodes the JSON with the operation's input Schema (`Schema.fromJsonString(operation.input)`), invokes it (or collects the stream for streaming kinds) and encodes the output with its output Schema. Invalid input and unknown operations fail with a `UsageError` that carries a recovery hint.

The SQLite database opens lazily on first use (`Effect.cached` + `Layer.build` of the driver layer inside the plugin scope), so `mao ops` never touches storage. The connection closes with the plugin's generation scope.

## Platform services

No `node:*` import in `src/` or `test/` (the `bench/` scripts keep theirs). The code depends on Effect services; each entry point provides them:

| Need                  | Effect service                                                         | Node entry ([cli.ts](src/cli.ts))                          | bun entry ([cli-bun.ts](src/cli-bun.ts))                 |
| --------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------- |
| `$MAO_HOME` directory | `FileSystem.makeDirectory`, `Path.join`, `Config` (`MAO_HOME`, `HOME`) | `NodeFileSystem.layer` + `NodePath.layer`                  | same (bun implements `node:fs` / `node:path`)            |
| Thread storage        | `effect/sql` `SqlClient` (tagged-template queries)                     | `@effect/sql-sqlite-node` (`node:sqlite`), imported lazily | `@effect/sql-sqlite-bun` (`bun:sqlite`), imported lazily |

The plugin takes the driver as `sqlite: (filename) => Layer<SqlClient, SqlError>` ([src/sqlite-node.ts](src/sqlite-node.ts) for Node). WAL is disabled (`disableWAL: true`): a one-shot process gains nothing from it and the original `node:sqlite` store did not use it. `homedir()` became `Config.NonEmptyString('HOME')`: Effect exposes no home directory.

Two entry points because `@effect/sql-sqlite-node` always opens `new DatabaseSync(file, { allowExtension: true })`, and bun 1.4.2's `node:sqlite` on macOS throws on that option ("built with SQLITE_OMIT_LOAD_EXTENSION"). A single entry choosing the driver at runtime does not bundle: rolldown hoists the external `bun:sqlite` import of the inlined dynamic import to the top of the file, which Node rejects. [bench/build.ts](bench/build.ts) builds `dist/mao.mjs` from `cli.ts` and `dist/mao-bun.mjs` plus both bun binaries from `cli-bun.ts`.

## How to run

```sh
node poc/startup/src/cli.ts ops                        # sources, Node type stripping
bun poc/startup/src/cli-bun.ts ops                     # sources on bun (bun:sqlite driver)
node poc/startup/src/cli.ts op run threads.create '{"title":"hello"}'
node poc/startup/bench/build.ts                        # dist/: rolldown bundles, compile-cache launcher, bun binaries (needs bun on PATH)
node poc/startup/bench/run.ts 30                       # hyperfine matrix -> bench/results.md (needs hyperfine)
MAO_PROFILE=1 node poc/startup/dist/mao.mjs threads list   # in-process breakdown on stderr
pnpm exec vitest run poc/startup
```

## Measurements

Machine: Apple M4 (10 cores), 24 GB, macOS (Darwin 27), Node v24.11.1, bun 1.4.2, hyperfine 2.0.0, effect 4.1.5, rolldown 1.3.3. **The machine was loaded** (load average 14–17 on 10 cores: other agents were running), so p95 values are inflated and medians carry a few ms of noise; compare variants within one table, not across tables.

Modes: **warm** = 3 warmup runs, caches filled. **cold** = V8 compile cache and SQLite database deleted before every run. **install** = cold plus a fresh copy of the artifact (new inode) before every run, i.e. the first run after installing or upgrading.

### Effect-platform migration: before / after

Same machine (load average 15–20), `dist/` built by [bench/build.ts](bench/build.ts) before and after the migration (`node:sqlite`/`node:fs`/`node:os` → `@effect/sql-sqlite-node` + `FileSystem` + `Path` + `Config`). Both builds measured **interleaved in the same hyperfine invocation** (`hyperfine -N --warmup 3 --runs 30`, before and after back to back per row), so the deltas are comparable on a loaded machine; the absolute values are not comparable with the matrices below.

| Variant                                      | Command      | Warm median before → after (ms) | Peak RSS before → after (MB) |
| -------------------------------------------- | ------------ | ------------------------------: | ---------------------------: |
| `node dist/mao.mjs`                          | ops          |              63.8 → 70.6 (+6.8) |           50.5 → 55.2 (+4.7) |
| `node dist/mao.mjs`                          | threads list |             65.7 → 76.7 (+11.0) |           52.9 → 57.4 (+4.5) |
| `node dist/mao-cached.mjs` (+ compile cache) | ops          |              58.5 → 66.0 (+7.5) |           49.1 → 52.5 (+3.4) |
| `node dist/mao-cached.mjs` (+ compile cache) | threads list |              63.6 → 68.2 (+4.6) |           51.4 → 54.8 (+3.4) |
| `bun build --compile`                        | ops          |              48.4 → 57.0 (+8.6) |           22.3 → 28.8 (+6.5) |
| `bun build --compile`                        | threads list |              54.3 → 62.9 (+8.6) |           25.9 → 31.2 (+5.3) |
| `bun build --compile --bytecode`             | ops          |              38.5 → 43.8 (+5.3) |           22.9 → 29.6 (+6.7) |
| `bun build --compile --bytecode`             | threads list |              40.6 → 45.1 (+4.5) |           26.4 → 32.0 (+5.6) |

A second interleaved run of `node dist/mao.mjs` gave +2.9 ms (`ops`) and +3.4 ms (`threads list`): the migration costs **~3–11 ms and ~3–7 MB** per invocation. Bundle: 141 → 219 KiB minified. In-process marks (`MAO_PROFILE=1`, median of 7 `threads list` runs on `node dist/mao.mjs`): module load 19.5 → 23.0 ms, kernel build (now including `Config`, `FileSystem.makeDirectory` and layer provision) 1.6 → 4.6 ms, command (now including the `effect/sql` client, statement compiler and `Reactivity`) 4.5 → 6.1 ms.

Where it comes from: not the Node builtins (`import 'node:sqlite'`, and `node:crypto` + `node:os` + `node:url` + `node:fs` + `node:path`, both measured within noise of an empty file, +1–3 MB), but the extra Effect JS: `effect/sql` (`Statement`, `SqlClient`, `Reactivity`, `Cache`, `Schedule`) and the `NodeFileSystem` implementation. Splitting the driver into a lazy chunk (rolldown `codeSplitting`) did **not** help (`ops` 80 ms vs 73 ms single file, same run): the big chunk is shared Effect code, and an extra module costs more than it saves. In the single-file bundle the driver's static `node:sqlite` import is hoisted to the top, so laziness now only holds when running from sources.

Budget impact: node bundle + compile cache is ~55 ms warm in the post-migration matrix (was ~46 ms), over the 50 ms budget; bun `--compile --bytecode` stays the only variant under every budget (28 ms warm, 31 MB).

### Packaging variants after the migration (`node bench/run.ts 30`, 30 runs each, full table in [bench/results.md](bench/results.md))

| Variant                                                    | Artifact             | `threads list` warm median / p95 (ms) | cold median (ms) | install median (ms) | Peak RSS (MB) |
| ---------------------------------------------------------- | -------------------- | ------------------------------------: | ---------------: | ------------------: | ------------: |
| `node src/cli.ts` (type stripping)                         | sources              |                         237.0 / 271.7 |            246.0 |                   — |         130.3 |
| `node src/cli.ts` + `NODE_COMPILE_CACHE`                   | sources              |                         176.6 / 209.7 |            332.9 |                   — |         100.9 |
| `node dist/mao.mjs` (rolldown, minified)                   | 219 KiB `.mjs`       |                           60.2 / 66.9 |             60.5 |                62.3 |          56.5 |
| `node dist/mao-cached.mjs` (+ `module.enableCompileCache`) | 219 KiB + cache dir  |                           55.1 / 61.4 |             64.3 |                   — |          53.5 |
| `bun dist/mao-bun.mjs` (bun runtime, bun entry)            | 215 KiB `.mjs` + bun |                           48.4 / 57.2 |             51.3 |                59.4 |          30.9 |
| `bun build --compile --minify`                             | 61.0 MB binary       |                           46.8 / 57.3 |             47.5 |               666.0 |          30.7 |
| `bun build --compile --minify --bytecode`                  | 63.6 MB binary       |                           28.0 / 34.3 |             31.1 |               690.2 |          31.0 |

### Packaging variants before the migration (earlier `node bench/run.ts 30`)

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

| Variant                                                                   | Module load done | Kernel build | Command (incl. SQLite open + query) |
| ------------------------------------------------------------------------- | ---------------: | -----------: | ----------------------------------: |
| `node src/cli.ts`                                                         |         160.1 ms |      1.67 ms |                             2.88 ms |
| `node dist/mao.mjs`                                                       |          17.4 ms |      1.44 ms |                             2.83 ms |
| `node dist/mao.mjs`, after the Effect-platform migration (7 runs, loaded) |          23.0 ms |       4.6 ms |                              6.1 ms |
| bun `--compile --bytecode`                                                |           3.8 ms |      0.55 ms |                             2.04 ms |

Conclusions from these numbers:

1. **The kernel is not the problem.** Building a generation with one plugin costs 0.5–1.7 ms; the command itself 2–3 ms.
2. **Unbundled `effect` is the problem.** From sources, `import 'effect'` alone costs ~110–190 ms over the node floor (hundreds of ESM modules resolved, stripped and evaluated); the kernel imports the barrel, so it pays all of it. `import 'effect/Effect'` costs ~30–60 ms. `await import('effect')` measured in-process: 153 ms.
3. **Bundling removes it.** A tree-shaken 140 KiB rolldown bundle loads in ~17 ms (219 KiB / ~23 ms after the Effect-platform migration); the remaining wall time is the runtime itself (node ≈ 40 ms, bun-compiled ≈ 15 ms).
4. `NODE_COMPILE_CACHE` helps sources (warm 435 → 215 ms) but cannot fix the module count; on the bundle, `module.enableCompileCache` gains ~10 ms warm and costs ~15 ms on the run that writes the cache.

### Against the budgets

| Budget           | node sources | node bundle (+compile cache)                | bun `--compile --bytecode`         | perry                              |
| ---------------- | ------------ | ------------------------------------------- | ---------------------------------- | ---------------------------------- |
| Warm < 50 ms     | ✗ 215–435    | ≈ 46–57 before, ✗ 55–60 after the migration | ✓ 21 (28 after)                    | ✓ 30                               |
| Cold < 200 ms    | ✗ 324–553    | ✓ 58–72                                     | ✓ 22 (560 first run after install) | ✓ 30 (331 first run after install) |
| Idle RSS < 50 MB | ✗ 96–126     | ≈ 50–53 before, ✗ 53–57 after (floor 41–47) | ✓ 23 (31 after)                    | ✓ 36                               |
| Services         | 0            | 0                                           | 0                                  | 0                                  |

## Recommendation

1. **Never run the CLI from sources outside development.** It misses every budget, purely from module loading.
2. **Default distribution: rolldown bundle on Node with `module.enableCompileCache`.** Portable, no extra runtime, keeps `node:sqlite` and full Node semantics; ~46 ms warm, ~60–70 ms cold, ~50 MB RSS before the Effect-platform migration, ~55 ms / ~64 ms / ~54 MB after it. It sits on the warm and RSS budgets: Node's own floor is ~40 ms and ~45 MB on this machine, so Node cannot get much under them.
3. **Release binary: `bun build --compile --minify --bytecode --format=esm`.** The only option that clears every budget comfortably today (~21 ms, ~23 MB) and runs the unchanged CLI including `node:sqlite`. Cost: 63 MB binary and ~0.6 s on the very first exec after install.
4. **Perry: `CANDIDATE`, watch.** It compiled and ran the whole Effect kernel CLI with `node:sqlite` unmodified (30 ms, 36 MB, 28 MB binary), which is remarkable, but it is an AOT reimplementation of JS semantics: Effect's fiber runtime, generators and `Schema` would need a conformance suite before trusting it with durable runs, and builds take ~20 s+ of LLVM.
5. **Porffor and scriptc: not viable for the kernel today.** Both run a tiny Effect program in ~10 ms with < 10 MB RSS, but porffor lacks `node:sqlite` and scriptc rejects Effect's own class expressions. Re-evaluate if the CLI ever needs a sub-15 ms path.

## DX notes

1. `bun build --compile --bytecode` defaults to CJS and rejects top-level await; pass `--format=esm`.
2. bun 1.4.2 implements `node:sqlite`, but not the `allowExtension` option `@effect/sql-sqlite-node` passes on macOS; bun gets `@effect/sql-sqlite-bun` from its own entry point (see [Platform services](#platform-services)).
3. `node:sqlite` (used by `@effect/sql-sqlite-node`) prints an `ExperimentalWarning` on every Node 24 call; the CLI filters that one warning ([src/main.ts](src/main.ts)).
4. hyperfine 2.0 changed its JSON export (`results[].measurements[].time_wall_clock.value`); [bench/run.ts](bench/run.ts) decodes it with a Schema.
5. On this machine `node -e 0` takes ~285 ms while `node empty.mjs` takes ~40 ms (`--no-experimental-strip-types` does not change it); cause not investigated, so the floor probe uses an empty file.
6. The user environment sets `NODE_COMPILE_CACHE`; the bench unsets it except for the variants that measure it.
7. porffor needs `libcrypto` and `libuv` via pkg-config for programs that touch Node builtins: `PKG_CONFIG_PATH=$(nix build nixpkgs#openssl.dev --print-out-paths)/lib/pkgconfig:… nix shell nixpkgs#pkg-config`.
8. Adopted: [src/commands.ts](src/commands.ts) runs `mao op run` through `kernel.operation(id)` + `isStreamingOperation` + `kernel.invokeEncoded` / `streamEncoded`; its local type guards and output encoding are gone and failures are the typed `WireError` union. The CLI still parses argv JSON itself and turns `InvalidInput` and an unknown id into a `UsageError` with a hint.

## Limitations

1. One plugin, two operations. A real profile with dozens of plugins grows bundle evaluation time; lazy plugin activation and per-command code splitting are untested here.
2. Measurements ran on a heavily loaded machine (load average 14–17); medians are indicative, p95 is pessimistic. No idle-machine rerun.
3. "Idle RSS" is peak RSS of a one-shot command, not a long-running idle process.
4. True cold start (OS page cache dropped with `purge`) was not measured: it needs sudo. "cold" here means no V8 compile cache and no database.
5. AOT compilers were tried only on bundled JS, not TypeScript sources; scriptc may do better with typed sources. No correctness suite was run against perry/porffor beyond the CLI output.
6. `mao op run` on streaming operations is implemented but untested (the plugin has no streaming operation).

## Recommended kernel and plan changes

1. **Kernel: import Effect from subpaths** (`effect/Effect`, `effect/Schema`, …) instead of the `effect` barrel. Matters only unbundled (dev, tests, plugin authors running sources) but there it is the single largest startup cost (~100 ms by the probes above). Unverified for the kernel itself: the probe compared `effect/Effect` with the barrel, not a rewritten kernel.
2. **Adopted** (see limitation 8): **Kernel: a boundary entry point that invokes by id with unknown input**, e.g. `kernel.invokeEncoded(id, json)` that decodes with `operation.input`, picks `invoke`/`stream` by kind and encodes with `operation.output`. Every boundary (CLI, MCP, RPC, federation peers) needs exactly this; doing it outside the kernel forces type guards and loses the error type ([src/commands.ts](src/commands.ts)).
3. **Adopted:** **Kernel: export kind guards** (`isUnaryOperation`, `isStreamingOperation`) that narrow `AnyOperation`.
4. **Plan 03: record the packaging decision** — bundle for every non-dev run (`DECIDED` candidate), Node bundle as default, bun `--compile --bytecode` as release binary, Perry as `CANDIDATE`. Name the reference hardware (Apple M4 here) and note that Node's own floor (~40 ms, ~45 MB) leaves no headroom under the warm and RSS budgets on Node.
5. **Plugin guideline: acquire resources lazily inside `setup`** (as the threads plugin does with `Effect.cached`), so commands that never touch a capability never pay for it; the plan's "lazy plugin activation" then has a concrete pattern. This is why `core-threads` does not take `SqlClient` as a setup service even though the kernel now allows it: the entry point would build the client (driver import + database open) for every command, `mao ops` included. A setup service fits capabilities that are cheap to provide or needed by every command.
