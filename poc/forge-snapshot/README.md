# forge-snapshot — the whole CLI as one program, pre-evaluated in a V8 startup snapshot

Proves that a profile's CLI can be "forged" into one module graph with every dynamic import inlined, evaluated ahead of
time and restored from a Node startup snapshot, and measures what that buys. Evidence, not product code.

## What it does

`build.ts` (run from the repo root on Linux):

1. Rolldown bundles `entry.ts` as **one CJS file** (`codeSplitting: false`): every `import()` becomes a lazy module
   initialiser in the same graph. `import.meta.*` maps to the bundle's own location (`chunks/forged.cjs`, beside a copy of
   `isolation/` so relative paths match the shipped layout).
2. Built-ins whose bindings a snapshot cannot hold (`node:sqlite`, `http`, `net`, `tls`, `child_process`, `worker_threads`,
   `tty`, …) become virtual modules of lazy proxies, and every `require` / `createRequire(...)` of them throws while the
   snapshot is being built, so a module that touches one stays lazy and initialises after deserialisation.
3. Every rolldown initialiser is renamed to record its first call (`FORGE_TRACE=<file>`). `--warm trace --trace a,b,…`
   replays the recorded order of real commands (`--help`, `status`, `threads list`, `-p`, `serve`: 1215 of 1774 modules)
   while building, so the snapshot holds exactly those modules, evaluated in their real order. Arbitrary order fails
   (`--warm every` broke on cycles: `reviewsBuiltin is not a function`).
4. esbuild re-minifies with `charset: 'ascii'`, then leftover regex literals are `\uXXXX`-escaped: one `…` made V8 keep the
   whole 13 MB script as UTF-16, 27 MB of large-object space in the snapshot.
5. `node --snapshot-blob snapshot.blob --build-snapshot chunks/forged.cjs`; run it with
   `node --snapshot-blob snapshot.blob -- <mao args>`.

`--bun --no-snapshot` keeps `bun:sqlite` real and stops after step 4: the single-graph program for `bun build --compile`.
`--exec-warm "a;b"` runs commands while building (below).

## Numbers (Linux box, Ryzen 7 3800X, Node 24.22.3; full table in `poc/forge-bench/README.md`)

|                          | Node bundle    | Snapshot, entry only | Snapshot, traced warm | Bun bytecode (shipped) |
| ------------------------ | -------------- | -------------------- | --------------------- | ---------------------- |
| blob / artifact          | 9.8 MB chunks  | 28.4 MB blob         | 37.0 MB blob          | 128 MB binary          |
| `--version`              | 30 ms / 48 MiB | 130 / 101            | 201 / 126             | 40 / 56                |
| `status --json`          | 551 / 148      | 474 / 161            | **392** / 161         | 243 / 144              |
| `threads list --json`    | 399 / 121      | 363 / 139            | **322** / 149         | 194 / 133              |
| `-p hi`                  | 907 / 183      | 787 / 184            | **717** / 179         | 487 / 183              |
| `serve` ready / idle RSS | 594 / 155      | 479 / 172            | **404** / 169         | 259 / 153              |

1. The traced snapshot removes the loader and module evaluation (CPU profile: loader 272 → 7 ms on `status`) and cuts
   heavy commands 19–32 % against the Node bundle, 15–20 % against Node's compile cache.
2. Deserialisation costs ~2.3 ms per MB of blob and is paid by every command: `--version` 30 → 201 ms, `--help` 231 →
   297 ms, and RSS +15–20 MiB. An empty user snapshot (6.4 MB) costs +10 ms.
3. It does not reach the Bun bytecode binary, which is the default install artifact.
4. V8 keeps the bytecode of functions that ran while the snapshot was built: a 20 000-line function's first call took
   44 ms from a cold snapshot and 0.25 ms from a warmed one (+1.6 MB blob). After deserialisation the CLI still spends
   ~70 ms in `(program)` on lazy compilation of command code that never ran at build time.
5. `--exec-warm "--help;--help --all;help threads"` ran the commands at build time but left a native handle
   (`global handle not serialized: [Foreign]`): executed warm-up needs a harness that closes every handle first.

## Correctness hazards found

1. Values read at module top level are frozen at build time: the span patch's `process.env.FORGE_SPANS` check was
   evaluated during warm-up, so spans never printed from the snapshot. Any `process.env`, `argv`, `cwd`, `Date.now()` or
   random seed read during module evaluation is a bug in a forged program.
2. `import.meta.resolve` cannot work in one CJS file (plugin-api shims, the manifest's catalog lookup fall back).
3. A snapshot run has no script in `argv[1]` (`main` inserts one); `isBuildingSnapshot()` through a proxy returned `0`.
4. The bundle's location is baked in: moving the artifact breaks `import.meta.url`-relative paths.
5. Native addons (iroh) stay external and load at run time only.

## Limits

Linux x64, Node 24.22.3 only; the blob is tied to the exact Node binary. Built for the bench home's paths. No user plugin
was loaded (`plugins.load` off in the minimal profile); `import()` of a plugin file after deserialisation is untested.
Nothing here is ported: the artifact does not beat the Bun binary, so it stays a measurement.

This also replaces an earlier belief recorded in [plans/31-deferred.md](../../plans/31-deferred.md) — that the whole CLI
fails at module evaluation (`createRequire('node:http')`) and so cannot be snapshotted at all. It fails only when the
bundle is snapshotted as it ships; give the built-ins no Effect equivalent a lazy proxy and keep the modules that touch
them lazy, and the snapshot builds. What the numbers say is not that it cannot be done, but that it is not worth doing.
