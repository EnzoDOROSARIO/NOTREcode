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
   its last passing run imported, from Vite's module graph; the result key hashes those files' current content. The
   global inputs are the toolchain, the `MAOCODE_*`/Node environment allowlist, and the tree outside the module graph:
   every file git tracks that is not module-shaped, plus every top-level file, every `package.json` and the harness
   roots (`tooling/test-leaks`, `patches`). A lane reads its fixtures through the FileSystem, and the graph holds
   imports only, so no import edge would make its pass miss when a fixture changed.
4. Only passes are stored, and only when the inputs did not change while the task ran — including the global inputs,
   which are recomputed after the run, so a lane that rewrote a fixture stores nothing and the report says
   `global inputs changed` — no test was retried or flaky and the run had no unhandled error. Only the `unit` project
   is cached: `system` tests spawn processes the module graph cannot see.

Two limits of that key, neither of them claimed as covered: an edit to any tracked non-module file (a doc, a JSON, a
fixture) misses every test file, which costs a rerun and never a wrong hit; and a module-shaped file a lane loads as
data (a `.ts` fixture read through the FileSystem), or any path outside the tree, is still not an input.

## Worker

`node tooling/cache/worker.ts <reviewed-full-git-sha> <typecheck|fmt|unit>` is the controlled worker lane: an account
holding a reviewed checkout earns the pass, and a land — or the next worker — reads it back, because the key hashes the
tree, the platform and the installed toolchain and both sides read the same `trusted-keys.json`.

```sh
node tooling/cache/worker.ts "$(git rev-parse HEAD)" fmt     # {"task":"fmt","sha":"…","ok":true,"detail":"earned",…}
node tooling/cache/worker.ts "$(git rev-parse HEAD)" unit    # the cache CLI's vitest: "detail":"hits:1,ran:0"
```

Before it opens the cache or starts a task the worker refuses with exit `8` and the fix, when the root it derives from
its own location is not the root of its Git work tree, when `HEAD` is not exactly the reviewed full 40-character SHA, or
when `git status --porcelain --untracked-files=all` is not empty. A pass for a tree nobody reviewed, or for bytes nobody
saw, is worse than no pass at all.

`typecheck` and `fmt` are the land's own gates from `Gates.gateList` (`typecheck:all`, `fmt:check`), run through
`Gates.runGate` against `openCache`, so a worker writes the key a land reads. `unit` delegates to this CLI's
`vitest --project unit --trust signed`, with its per-file manifests, its `unit`-only restriction and its real exit
status. The menu is fixed and no argument reaches a task; a cache miss, a red task and a cache this machine cannot use
all run cold.

### Provisioning a worker

1. **A dedicated Linux account**, never a person's login, so the key, the store and the checkout belong to the lane and a
   land can be told which machine signed what.
2. **The pin, out of band**: the reviewer's `git rev-parse HEAD` is written into the service unit, and the checkout is
   `git fetch`ed and `git checkout`ed to exactly that SHA. Never a branch, a tag or a moving remote.
3. **A frozen install at that SHA** (`pnpm install --frozen-lockfile`): the key hashes `node_modules/.pnpm/lock.yaml`,
   so a warm cache is only reusable by a machine whose dependency tree is the reviewed one.
4. **Its own signing key**, generated as that account (`node tooling/cache/main.ts keygen --write`), kept `0600` and
   outside the tree (`MAOCODE_CACHE_SIGNER_FILE`), its public half enrolled by a commit to `trusted-keys.json` that is
   reviewed like code. The seed never enters argv, a task payload or a log.
5. **A scoped token** for the existing coordinator or R2 API (`MAOCODE_CACHE_URL`, `MAOCODE_CACHE_TOKEN`): a cache write
   token of the installation's own, never the owner credential, which reaches `@ui` and `@admin`.
6. **Trusted checkouts only.** Vitest loads the project's code in the worker's own process: this lane is not a sandbox.
   The token and the key stay in the service manager's environment and are never handed to `fleet.run`, `fleet.exec`, an
   agent, a PR or a VCS-free snapshot. No build output is restored here and no heavy, system or acceptance suite is
   cached through it.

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
