# Remote cache for checks and tests

> Versioned 2026-11-29 from the lead thread's working copy (`thread-410c9f/.tmp/plans/remote-cache.md`). Landing status
> of this file's chunks: **1** landed with the prototype; **2** landed 2026-11-29 (R2 Worker in `deploy/src/cache-worker.ts`
> as the default, the fleet coordinator as `plugins/cache` + `/v8/artifacts` on `mao serve`); **3** landed 2026-11-29
> (`tooling/cache/keys.ts`: per-machine Ed25519 key files, enrolment by a commit, gate-mode refusals); **5** landed
> 2026-11-30 for the nightly audit (`tooling/cache/audit.ts`, the scheduled `audit --since 24h` CI step); **4** landed
> 2026-11-30 for the land's gates; **6–8** are still open. The measured numbers below are the prototype's (`cache/v1` @ `a73e7333`), not the landing's.

Status: research + prototype. Branch `cache/v1` (pushed from emi-wsl, worktree `~/wt/p-remote-cache`), code in
`tooling/cache/`. Numbers measured on emi-wsl (WSL2, 16 threads) while other agents loaded it (load average 13–36):
wall times are noisy, hit/miss counts are not.

Question: should maocode skip a check or a test that already passed anywhere (CI, a laptop, emi-wsl, m1, CachyOS) for
the same inputs? **Answer: yes for the static gates and for unit test files, as a content-addressed, signed result cache
on Turborepo's open HTTP API; no for the system/acceptance suites until test-select's recorded footprints exist.**

## Numbers (emi-wsl, `cache/v1` @ `a73e7333`, base `main` @ `47a52e87`)

Load average 15–29 throughout (other agents); times are wall clock of the whole `node tooling/cache/main.ts …`
invocation, including Node boot and the git tree read.

| Scenario | Gates: typecheck + lint + regen-check | Unit project, 725 files |
| --- | --- | --- |
| Bare commands, no tool | 7.1 + 21.9 + 55.9 s (sequential) | `vitest run --project unit`: 494.5 s, 91 tests in 45 files failed (mostly 2 s timeouts under load, some red on main) |
| Cold, empty stores (runs + records) | 63.1 s | 496.0 s, 0 hits |
| No change, rerun | **1.6 s** (3 hits, ~0.1 s each) | **65.5 s**: 666 hits, 59 ran (files failing under load are never stored, so they always rerun) |
| Other machine: empty local store, remote only, `--trust signed` | 0.17 s/task from HTTP | **51.8 s**: 676 hits from the remote, 49 ran |
| Edit `plans/README.md` (no task reads it) | all hits | — |
| One-file edit, leaf (`plugins/backlog/src/*.ts` for gates; median-fan-out `plugins/agent-loop/src/tool-scheduler.ts` for tests) | typecheck + lint + regen rerun (whole-tree tasks: 54.5 s); revert → hits | **221.8 s**: 243 ran, 482 hits |
| One-file edit, central (`plugins/models/src/errors.ts`) | — | 298.8 s: 316 ran (`vitest related` selects 279 for the same edit) |
| Revert the edit | all hits again | 70.0 s / 63.2 s: 674 / 672 hits |
| Store size | — | 16 MB for 1 812 entries (manifests carry the import list) |

Fan-out (from the 675 manifests): an edited source file is imported, transitively, by p25 109 · **p50 193** · p75 237 ·
p90 265 test files (max 557, `packages/kernel/src/id-prefix.ts`). The cache cannot beat the import graph: a typical
one-file change still reruns ~30 % of `unit`; test-select's recorded reads (§2.6) are what shrinks that number.

Correctness:

1. `tooling/cache/test/cache.test.ts` (3 tests): keys move with an edited, added or deleted input, a top-level file, an
   env value and the argv, and not with a file outside the roots or an ignored one; a pass is reused, an edit reruns,
   a failure is never served; a tampered field, a signature moved to another key and a stranger's key all fail
   verification; `--trust signed` refuses an unsigned local entry. Fails when the working-tree hashing is removed
   (mutation checked: 2 of 3 tests go red), passes with it.
2. Live: appending a comment to `plugins/models/src/errors.ts` reran exactly the 9 `plugins/models` files that import
   it and kept `tooling/land/test/queue.test.ts` as a hit; reverting served all 10 from the cache.
3. Found and fixed during measurement: Vite's module graph is shared by the whole run, so a dynamic import resolved by
   one file adds edges another file's walk follows; the same file recorded 589 imports alone and 753 inside the full
   run, and the revert after an edit missed 280 files. Manifests now keep the union of their passes (only ever more
   inputs ⇒ only ever more misses); the revert then hit 674 / 725.

## 1. Survey

| Tool | Key | What it stores | Nondeterminism / flakes | Who may write |
| --- | --- | --- | --- | --- |
| Turborepo | hash of the package's git-tracked inputs (or `inputs` globs), its resolved deps from the lockfile, `env`/`globalEnv` values, global files, task config | outputs tarball + the task's log, replayed on a hit | only successes are stored, a failure is never replayed | Vercel token or self-hosted API token; optional HMAC-SHA256 artifact signature with a shared `TURBO_REMOTE_CACHE_SIGNATURE_KEY`; `--cache=remote:r` reads only |
| ducktors/turborepo-remote-cache | (server) | blobs on local disk, S3 (R2 via endpoint), GCS, Azure | n/a | static bearer token or JWT; does not check signatures itself (clients do) |
| Nx / Nx Cloud | `namedInputs` file sets, runtime command outputs, env vars, external dep versions, nx version; Nx Cloud "Ultracache" records files a task reads | outputs + terminal output | Nx Cloud flags a task as flaky when the same hash gave different results, retries it on another agent (max two attempts) | read-only vs read-write tokens; bucket-based self-hosted packages (`@nx/s3-cache`…) deprecated 2026-05-21 for **CREEP** (CVE-2025-36852: anyone who can write a bucket can poison any branch's entry) |
| Bazel (+ bazel-remote, BuildBuddy) | action digest = command line + env + input Merkle tree (content hashes), platform | ActionResult (exit code, stdout/stderr digests, output digests) in an action cache, blobs in a CAS ([REAPI](https://buf.build/bazel/remote-apis/docs/main:build.bazel.remote.execution.v2)) | failing tests are never cached; `flaky_test_attempts`; tags `external` (never cache the test result), `no-remote-cache` | docs: "you may want only your CI system to be able to write"; `--remote_upload_local_results=false` for devs; BuildBuddy read-only API keys |
| Gradle build cache | task class + classpath + declared input properties/files (normalized) + output property names | task outputs | only `@CacheableTask`/declared-output tasks; tasks must not use non-repeatable outputs as inputs | recommended: CI populates from clean builds, developers only load (`push = isCiServer`) |
| sccache | compiler binary hash + arguments + preprocessed source (blake3 for C/C++) + selected env | object files | n/a (compilers deterministic) | S3/R2/GCS/Redis/…; `SCCACHE_S3_RW_MODE=READ_ONLY` |
| Pants | process digest (argv, env, input digest) per test file target | process results, per file | per-file processes; failing processes not cached by default (issue #8292 added the knob); `--force` | REAPI remote cache (bazel-remote, BuildBuddy…) |
| moonrepo | task hash (inputs, deps, env, toolchain) | outputs | — | any Bazel REv2 server (bazel-remote) |
| Vitest | **no result cache.** `results.json` (durations + failed-first ordering) under Vite's `cacheDir`; `--changed`; `experimental.fsModuleCache` persists transforms | — | `retry`, `TestCase.diagnostic().flaky` | local only |
| GitHub Actions cache | user-chosen immutable key + restore-key prefixes | any directory, 10 GB/repo | — | branch-scoped: a branch reads its own and the default branch's caches; runs from other events on the default branch get read-only access; cache poisoning from a compromised PR job is a known attack class |

Sources: [Turborepo caching/remote caching](https://turborepo.dev/docs/core-concepts/remote-caching),
[Turborepo env vars](https://turborepo.dev/docs/crafting-your-repository/using-environment-variables),
[Turborepo `run --cache`](https://turborepo.dev/docs/reference/run),
[turbo only caches successes](https://cachely.dev/turborepo-remote-cache),
[ducktors/turborepo-remote-cache](https://github.com/ducktors/turborepo-remote-cache),
[its storage providers](https://ducktors.github.io/turborepo-remote-cache/supported-storage-providers.html),
[signature issue #394](https://github.com/ducktors/turborepo-remote-cache/issues/394),
[Nx inputs](https://nx.dev/docs/reference/inputs), [Nx caching tutorial (Ultracache)](https://nx.dev/docs/getting-started/tutorials/caching),
[Nx flaky tasks](https://nx.dev/docs/features/ci-features/flaky-tasks), [Nx flaky tests KB](https://nx.dev/docs/kb/flaky-tests-in-ci),
[Nx self-hosted cache deprecation (CREEP)](https://nx.dev/docs/reference/deprecated/self-hosted-cache-packages),
[Bazel remote caching](https://bazel.build/remote/caching), [Bazel test tags](https://bazel.build/reference/be/common-definitions),
[Bazel test caching](https://bazel.virtuslab.com/book/1~2~1/), [BuildBuddy auth](https://www.buildbuddy.io/docs/guide-auth/),
[Gradle build cache](https://docs.gradle.org/current/userguide/build_cache.html),
[Gradle cache concepts](https://docs.gradle.org/current/userguide/build_cache_concepts.html),
[sccache S3/R2](https://github.com/mozilla/sccache/blob/main/docs/S3.md), [sccache caching](https://github.com/mozilla/sccache/blob/main/docs/Caching.md),
[Pants test goal](https://www.pantsbuild.org/stable/docs/python/goals/test), [Pants #8292](https://github.com/pantsbuild/pants/issues/8292),
[Pants in CI](https://www.pantsbuild.org/dev/docs/using-pants/using-pants-in-ci),
[moonrepo remote cache](https://moonrepo.dev/docs/guides/remote-cache),
[Vitest fsModuleCache](https://main.vitest.dev/config/fsmodulecache.html), [Vitest cache explained](https://buildpulse.io/blog/vitest-cache-explained-ci),
[GitHub Actions dependency caching](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching).

What the survey settles:

1. **Key on content, not on git history.** Every serious tool hashes input bytes plus toolchain plus selected env.
   A diff-based skip (what `tooling/land` `paths` and CI's `changes` job do today) is a special case that only works
   between two known commits; a content key works across machines and branches.
2. **Store only passes.** Turborepo, Bazel and Pants never replay a failure; a failure costs a rerun, never a wrong
   green.
3. **Writers are the trust boundary.** Bazel, Gradle, sccache and BuildBuddy all converge on "CI writes, developers
   read". Nx's CREEP shows that an upload credential alone is not enough when the bucket is shared across branches: a
   result must be bound to who produced it. Turborepo's HMAC signing uses one shared secret, so every reader that can
   verify can also forge; **asymmetric signatures** (one key per writer, public keys in the repo) are the fix.
4. **Flakes are detected by hash disagreement** (Nx Cloud) or a rerun that flips (Bazel `flaky_test_attempts`,
   Ataraxy land): a flaky pass must not be stored.
5. **Per-file test caching needs per-file inputs.** Pants does it with explicit dependency inference per test file;
   Nx Ultracache and Ataraxy land record what a task actually read. Vitest has no result cache at all.

## 2. Design for maocode

### 2.1 Keys

1. **Tree snapshot once per run:** `git ls-files -s` (blob ids of the index) + `git status --porcelain -z
   --untracked-files=all` (only dirty/untracked files are re-hashed with `git hash-object`). Ignored files never
   count; deletions drop out. `key typecheck lint regen-check` (three tree reads, Node boot included) takes 1.8 s on
   emi for 4 776 tracked files.
2. **Task key** = sha256 of `task name, argv, node version, platform-arch, sha256(node_modules/.pnpm/lock.yaml) (the
   installed tree, not just the lockfile), the task's env allowlist values, and (path, blob id)` for every input file.
   Inputs = every file under the task's declared roots + every top-level file (lockfile, configs, `package.json`).
   Roots err wide: `typecheck`/`lint` read all code trees, `regen-check` reads the generator sources plus the
   generated files (`tooling/regen/generated.ts`).
3. **Test file key, two levels (ccache "direct mode"):** a *manifest* keyed by (global test inputs, project, file path,
   file blob) lists the repo files the file's last passing run imported; the *result* key hashes those files' current
   blobs. An edit to any import → miss → run → new manifest. Global test inputs: every top-level file, every
   `package.json`, `tooling/test-leaks/**`, `patches/**`, toolchain, `MAOCODE_*`/`NODE_*`/`TZ`/`CI` env values
   (minus `MAOCODE_CACHE_*`).
4. **Where imports come from:** v1 walks Vite's SSR module graph from the test file after the run (static and
   transformed dynamic imports). It misses `fs` reads, spawned processes and path-built imports nobody transformed —
   so only the `unit` project is cacheable. v2 takes test-select's **strace footprints** (§2.6) as the dependency set,
   which also covers fixtures, probes and child processes; then `system` becomes cacheable.

### 2.2 Results

`{version, key, task, ok, millis, at, log (last 40 lines), deps?, signer, signature}`. Artifacts (junit, coverage,
built bundles) go to a CAS (`cas/<sha256>`) referenced by digest — the REAPI split — so a hit can restore outputs; v1
tasks are pure checks and produce none. A pass is stored only when (a) it passed, (b) no test in the file was retried
or flagged flaky, (c) the run had no unhandled errors, (d) the inputs read before and after the run are identical
(an agent editing the tree mid-run cannot plant a pass for bytes that never ran).

### 2.3 Storage

1. **Local dir** (`~/.cache/maocode/task-cache/<aa>/<key>.json`, atomic rename) always first; a remote hit backfills it.
2. **Remote = Turborepo's `/v8/artifacts/:hash` API**: adopt, not build. One protocol covers ducktors'
   server (Node, MIT, local/S3/R2/GCS/Azure — measured here), Vercel, and any Turbo-compatible host; a Cloudflare
   Worker in front of the **R2 bucket that already mirrors releases** is ~40 lines (GET/PUT/HEAD keyed by path, bearer
   check) and can live in `deploy/`. Prefix keys with `cache/` so the release mirror's lifecycle rules stay separate.
3. Later backends, same interface: the fleet coordinator (a `cache.get/put` operation on `mao serve`, so it is a plugin
   and reachable on every channel), or a REAPI server (bazel-remote/BuildBuddy) if artifacts grow large.

### 2.4 Trust

1. **Everyone reads** (read token or a public-read bucket: entries hold no secrets — logs are the last 40 lines of
   checks that passed).
2. **Only enrolled writers write**: the remote upload token is given to CI and enrolled machines; each writer also holds
   an **Ed25519 key** (`MAOCODE_CACHE_SIGNER` + `MAOCODE_CACHE_SIGNING_KEY`, a `secret:` alias in maocode) and signs
   every entry. `tooling/cache/trusted-keys.json` (in the repo, reviewed like code) lists public keys. A reader in gate
   mode (`--trust signed`) ignores anything not signed by a listed key, so a leaked upload token or a compromised bucket
   cannot plant a green (CREEP), and a signature cannot be moved to another key (the key is inside the signed bytes).
3. Inner loop (`--trust any`, the default): also accepts unsigned entries **this machine** wrote to its local dir.
4. Enrolment = a commit adding a public key; revocation = a commit removing it (old entries signed by it stop counting
   at once).

### 2.5 What a cached pass may prove

1. `tooling/land` and the integration queue count a cached pass as a gate **only** when it is signed by a trusted key
   and the task is declared deterministic. v1: `typecheck`, `lint`, `fmt:check`, `regen --check`, `map --check`,
   `features:check`, `obvious:check` (pure functions of the tree + toolchain), and `unit` test files.
2. **Never cached as pass:** a test file that was retried or flagged flaky in that run; any file in the land's
   `FLAKY_UNDER_LOAD` list or a `known-flaky` list (to add, next to `tooling/land/selection.ts`); `system` and
   `acceptance` projects (spawn processes, network, browsers) until §2.6 v2; `budget-ratchet` (reads two commits, not
   one tree).
3. A test that fails **only under load** (emi's baseline shows dozens of 2 s timeouts at load 20–36) is simply not
   stored, so it reruns each time — the cache never hides it, and it reruns *alone* on a cache-mostly run, which is
   where it passes. That is the right default, but the land must keep classifying it (batch vs alone) rather than
   trusting a quiet-machine pass from another host.
4. Nightly full uncached run on main (`--no-read`) is the net for an undeclared input: any file whose cached verdict
   disagrees with the fresh one is a key bug, reported, and its manifest is dropped.

### 2.6 How it composes

1. **Test selection (p-land-race, `test-select/v1`).** Selection answers "which files can this change affect";
   the cache answers "which of those already passed for these exact bytes somewhere". Run = selected ∖ cached-pass.
   The two share one primitive: a per-test-file dependency set. Once test-select records strace footprints
   (`reads`, `dirs`, `probes`), the cache's manifest **is** the footprint: result key = hash(footprint blobs + listed
   dir entries + absence of probes). Then `system` files become cacheable and the module-graph v1 is retired.
   Selection still matters without a cache hit: on a fresh change nothing is cached, selection bounds the run.
2. **Gate caches (r-gate-cache, m1).** Content-hash caches inside `regen`/`map`/`features` make the *miss* cheaper
   (skip unchanged generators); the result cache makes the *hit* free (skip the process). Share
   `tooling/cache/inputs.ts` (`readTree`, `selectInputs`, `digest`) so both hash the same tree the same way, and let a
   generator's own cache use `Stores.localStore` for its sub-results.
3. **`tooling/land`.** Its gate list already declares `paths` per gate; v1 copies those roots into
   `tooling/cache/tasks.ts`. Chunk 3 makes `gates.ts` import the task list from there (one source), so `runAll` /
   `runAgain` consult the cache before spawning — and `runAgain`'s "moved base" reuse becomes a special case of a key
   hit.
4. **CI.** `ci.yml`'s `changes` job skips whole suites by path; with the cache, each job runs `tooling/cache` instead of
   the bare command and signs with the CI key (`secrets.MAOCODE_CACHE_SIGNING_KEY`), so a commit already proven on
   emi (or on a previous push) costs CI seconds, and vice versa.

## 3. Prototype (`cache/v1`)

`tooling/cache/`:

| File | What |
| --- | --- |
| `inputs.ts` | tree snapshot from git, input selection by roots, length-prefixed sha256 |
| `store.ts` | entry schema, Ed25519 sign/verify (`effect/crypto` Signature), local dir store, Turborepo-API HTTP store, trusted lookup with local backfill |
| `tasks.ts` | `typecheck`, `lint`, `regen-check` with their roots and env; global test inputs |
| `cache.ts` | `runTask` (key → lookup → run → store if passed and inputs unchanged), `runVitest` (per-file two-level keys, in-process `createVitest`, module-graph deps) |
| `main.ts` | `run <task>…`, `vitest [--project p] [filter]…`, `key`, `keygen`; `--no-read`, `--trust signed` |
| `test/cache.test.ts` | keys move with edited/added/deleted inputs, top-level files, env, argv, and not with files outside the roots or ignored; a pass is reused, an edit reruns, a failure is never served; signatures: tamper, moved key, stranger key, `signed` vs `any` trust |

Remote under test: ducktors/turborepo-remote-cache 3.0.4 on emi (`STORAGE_PROVIDER=local`, bearer token, bound to
127.0.0.1, stopped after the run), so the HTTP path is the same one an R2-backed instance serves. The signing key used
for the numbers is a throwaway (`trusted-keys.json` on the branch holds its public half, name `emi-wsl`); regenerate
with `keygen` before enrolling anything real.

Not in v1: artifacts/CAS, `fmt`/`map`/`features`/`obvious` tasks (same shape, one line each in `tasks.ts`), wiring into
`tooling/land` and CI, the R2 Worker, a known-flaky list.

## 4. Limits

1. **Module graph ≠ everything a test reads** (fixtures via `fs`, `mao` children, path-built `import()` nobody
   transformed, resolution probes: adding `foo.ts` next to an imported `foo/index.ts`). v1 restricts caching to the
   `unit` project and relies on the nightly uncached run; v2 uses strace footprints.
2. **`isolate: false`.** Running only the misses changes which files share a worker; a file that passes only after
   another file warmed shared state can newly fail. Same caveat test-select records; fix the test.
3. **Environment outside the tree** (time, network, `$HOME`, `/etc`): keyed only through the env allowlist and the
   Node version. A test that reads the network must not be in `unit`.
4. **Root lists are hand-written.** A task that starts reading a new root is a wrong hit until the list follows; the
   nightly `--no-read` comparison catches it. Recording reads (strace, like Nx Ultracache) is the robust fix.
5. Platform is in every key: a pass on emi (linux-x64) does not count on m1 (darwin-arm64). Intended for tests; for
   `lint`/`fmt`/`regen` a platform-free key could be opted into later.

## 5. Chunks

| # | Chunk | Proof | Status |
| --- | --- | --- | --- |
| 1 | Land `tooling/cache` from `cache/v1` (+ `fmt`, `map`, `features`, `obvious` tasks; roots shared with `tooling/land/gates.ts` from one list) | `tooling/cache/test` green; `node --run cache -- run …` hit on rerun | prototype done, needs review |
| 2 | Remote: Cloudflare Worker in `deploy/` serving `/v8/artifacts/:hash` (GET/HEAD/PUT) on the release R2 bucket under `cache/`, read token + write token as `secret:` aliases; **and** the fleet coordinator (`plugins/cache`: `cache.get`/`put`/`delete`/`stats`, mounted as the same wire API on `mao serve`) | a second machine (m1) gets hits from entries emi wrote | **landed 2026-11-29**: both adapters, `deploy/test/cache-worker.system.test.ts` + `packages/runtime/test/cache-route.system.test.ts` + `plugins/cache/test/cache.test.ts` |
| 3 | Enrol writers: CI key (`secrets.MAOCODE_CACHE_SIGNING_KEY`), emi, m1, CachyOS; public keys in `trusted-keys.json` | entries from a non-listed key are ignored in `--trust signed` (test exists) | **landed 2026-11-29** for the mechanism (`tooling/cache/keys.ts`, `tooling/cache/test/keys.test.ts`, `keygen --write` + `enroll --write`); each machine's key still has to be enrolled by its own commit |
| 4 | `tooling/land` + integration queue consult the cache before each gate (`--trust signed`, deterministic gates only), JSON step line says `hit` | a land of an already-proven stack skips typecheck/lint/regen/unit-cached files | **landed 2026-11-30** for the land's gates (`tooling/land/cache.ts` + `gates.ts` `runGate`): `tooling/land/test/cache-remote.system.test.ts` runs two machines' keys over one store and machine B reports `cached <gate> from vibe-linux-a` for typecheck/lint/fmt while the tests still run; `cacheSummary` counts them for the final line. Still open: the integration queue, and the JSON step line |
| 5 | Nightly `--no-read` run compares every stored gate verdict with a fresh run and drops the ones that disagree (`--drop`) | nightly report: 0 disagreements | **landed 2026-11-30** for the audit (`tooling/cache/audit.ts`, `tooling/cache/test/audit.test.ts`, CI's scheduled `audit --since 24h` step without `--drop`); CI gates still do not read the cache or sign |
| 6 | Test-select footprints as manifests (after `test-select/v1` lands): strace reads/dirs/probes replace the module graph; `system` becomes cacheable; known-flaky list next to `tooling/land/selection.ts` | planted-bug eval from test-select still caught with the cache on | blocked on test-select |
| 7 | `cache` plugin: `cache.get/put/stats/verify` operations (exposed on every channel; `mao serve` can host the store; a Checks card shows hit/miss) | operation tests + CLI evidence | CANDIDATE |
| 8 | Artifacts CAS for tasks with outputs (`docs:build`, CLI bundle, junit/coverage) | a hit restores the outputs byte-identically | DEFERRED |

Resume here: chunk 4's integration queue and JSON step line; chunk 5's audit landed 2026-11-30
(`node --run cache -- audit --since 24h`, `tooling/cache/audit.ts`), so a nightly disagreement is the signal to read.
Owner decisions in the summary below.

## 6. Decisions for the owner

1. Adopt Turborepo's HTTP API as the wire protocol (ducktors server, or a tiny R2 Worker) rather than REAPI: one
   JSON entry per key is all v1 needs. REAPI (bazel-remote/BuildBuddy) only if artifacts (chunk 8) get large.
2. Trust model: Ed25519 per writer + keys in the repo, `--trust signed` for gates, local unsigned only for the inner
   loop. Alternative (Turborepo HMAC shared secret) rejected: every verifier could forge.
3. Platform stays in the key (a linux pass does not prove darwin). Could relax for lint/fmt/regen later.
4. **DECIDED 2026-11-29**: the `/v8/artifacts` write token is the installation's own `secret:` alias and never its owner
   credential. The route used to fall back to `secret:SERVER_OWNER` when `cache.writeToken` was unset, so every fleet
   writer had to hold the credential `mao serve` mints for the owner — the one that carries `@ui` and `@admin` — while the
   setting's own description said an unset token refuses every write. The fallback is gone: with no `cache.writeToken`
   every `PUT` is refused (`500`) and the refusal names the two commands that give a writer a key of its own
   (`mao secrets set CACHE_WRITE_TOKEN`, then `mao config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'`). The cost is
   the "no extra step" setup: a serving installation enrols one writer key per writer machine, which is what chunk 3
   already asks each machine for its signing key. Proved by `packages/runtime/test/cache-route.system.test.ts` (the owner
   token no longer writes) and `plugins/cache/test/tokens.test.ts` (the rule and the hint are the plugin's).
