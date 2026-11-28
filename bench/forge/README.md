# Forge startup benchmark

Run from the repository root on a macOS machine with Node, Bun and Hyperfine:

```sh
node apps/cli/build.ts --out-dir /tmp/mao-forge-2026-11-28/baseline --no-binaries --no-web
node bench/forge/profile-build.ts \
  --profile minimal \
  --baseline /tmp/mao-forge-2026-11-28/baseline \
  --dist /tmp/mao-forge-2026-11-28/profile \
  --work-dir /tmp/mao-forge-2026-11-28/profile-resolve
node bench/forge/measure.ts \
  --profile minimal \
  --dist /tmp/mao-forge-2026-11-28/baseline \
  --profile-dist /tmp/mao-forge-2026-11-28/profile \
  --work-dir /tmp/mao-forge-2026-11-28/measure \
  --runs 10 --warmup 3 --settle-ms 3000 \
  --output bench/forge/results/forge-2026-11-28.json
```

`measure.ts` owns a scratch `MAOCODE_HOME` and project, creates a thread, primes the generated CLI manifest, then checks every command's exit status while recording Hyperfine samples for `status --json` (cold process start), `--help`, and `threads list --json`. It also measures `serve` idle RSS and physical-footprint output after readiness plus a configurable settling interval. A dummy `secret:BENCH_TOKEN` reference and benchmark-only environment value keep serve from minting or printing an owner credential. No user home or config is read.

The baseline and compile-cache pair use the same Node bundle; `NODE_COMPILE_CACHE` is the only difference. The profile spike asks that isolated baseline to resolve `--profile minimal`, then uses that exact built-in list to statically filter Rolldown's runtime and capability built-in arrays. The three variants are baseline without cache, baseline with a warmed Node compile cache, and the profile-specific bundle without cache. Raw Hyperfine measurements, per-sample exits, RSS, machine versions, `jj` change id, uptime, and artifact bytes are kept in the JSON file.

The profile output is an experiment, not a forge artifact contract. The command catalog is specialized for one resolved profile, so profile-disabled help commands may disappear. Config edits, trusted or installed plugins, invalidation, integrity, artifact reuse, runtime fallback, and behavioral parity across profiles are not implemented. The build intentionally omits web assets and Bun binaries so the paired CLI experiments use one source build. “Cold start” means a new Node process with a primed isolated home and a warm OS file cache; this script does not flush the machine's file cache.
