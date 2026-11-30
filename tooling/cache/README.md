# cache

`node tooling/cache/main.ts` runs a check or a set of test files only when no trusted pass exists for exactly the same
inputs, on this machine or on a shared remote. Prototype (`cache/v1`); the design and measured numbers are in the
remote-cache plan.

## Usage

```sh
node tooling/cache/main.ts run typecheck lint regen-check   # one JSON line per task: hit, or ran and stored
node tooling/cache/main.ts vitest [--project unit] [filter…] # per test file: only the files without a cached pass run
node tooling/cache/main.ts key typecheck                    # the key and how many input files it covers
node tooling/cache/main.ts keygen                           # a new Ed25519 seed (secret) and its public key
node tooling/cache/main.ts audit --since 24h                # rerun what the store served today and report a disagreement
```

| Flag                         | Effect                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `--no-read`                  | run everything, still storing passes (the uncached baseline)                            |
| `--trust signed`             | count only entries signed by a key in `trusted-keys.json` (what a gate must use)        |
| `--since <24h\|7d\|instant>` | `audit` only the passes earned at or after this moment (`7d`, `30m`, or an ISO instant) |
| `--drop`                     | `audit` also deletes each disagreeing entry from every store (never the default)        |

| Variable                                                         | Meaning                                                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `MAOCODE_CACHE_DIR`                                              | local store, default `~/.cache/maocode/task-cache`                                                     |
| `MAOCODE_CACHE_URL`, `MAOCODE_CACHE_TOKEN`, `MAOCODE_CACHE_TEAM` | a remote speaking Turborepo's `/v8/artifacts/:hash` API (e.g. ducktors/turborepo-remote-cache over R2) |
| `MAOCODE_CACHE_SIGNER`, `MAOCODE_CACHE_SIGNING_KEY`              | this writer's name and Ed25519 seed; without them nothing is signed or uploaded                        |

## Keys

1. The tree is read once from git: `ls-files -s` blob ids, plus `git hash-object` for what `status` reports dirty or
   untracked. Ignored files never count.
2. A task key hashes the task, its argv, the Node version, the platform, the installed dependency tree
   (`node_modules/.pnpm/lock.yaml`), its environment allowlist and every file under its roots plus every top-level file.
3. A test file has a manifest (keyed by the file, its project and the global test inputs) listing the repository files
   its last passing run imported, from Vite's module graph; the result key hashes those files' current content.
4. Only passes are stored, and only when the inputs did not change while the task ran, no test was retried or flaky and
   the run had no unhandled error. Only the `unit` project is cached: `system` tests spawn processes the module graph
   cannot see.

## Audit

`node tooling/cache/main.ts audit --since 24h` is the nightly check on the store: for every task whose signed pass the
store holds inside the window, it computes today's key, reruns the command with the cache unread and compares the fresh
verdict with the stored one. A content-addressed key means both describe the same bytes, so a disagreement is a
nondeterministic task or a pass that lied. One JSON line per disagreement (`task`, `key`, `writer`, `stored`, `fresh`,
the rerun's output) plus a summary line; any disagreement exits `1`. It stores nothing, so it needs a read credential.

Nothing is deleted without `--drop`: a stored pass is another machine's work and a person decides. `--drop` deletes the
key from each configured store through the same `store.ts` API, and the row reports which store removed it (`dropped`)
and which refused (`refused`): the wire API this version speaks has no `DELETE`, so a remote answers `refused` and the
report says so instead of claiming a removal it did not make.
