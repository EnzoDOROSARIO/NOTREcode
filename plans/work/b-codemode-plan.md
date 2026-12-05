# b-codemode: a pre-started code-mode sandbox

Planner: 2026-12-05, on `main@origin` (`be228c22`). Decision: [r19-research](r19-research.md#decisions-maocode-lead-2026-12-05)
row 4 (`DECIDED`): "A pre-started codemode sandbox behind a setting, off until a bench shows the win; the bench records its
idle memory." Origin: pi-fabric's "0 ms boot" ([r19 §10](r19-research.md#10-monotykamarys-post-pi-fabric)). Read-only
speculation (r19 §10 item 2) is **not** in this plan.

## Today

1. `plugins/codemode/src/sandbox.ts` `makeSandbox().execute` spawns one `node --permission … sandbox-runner.ts` per
   program inside `Effect.scoped`, then writes the `{t:'start'}` line. The child (`sandbox-runner.ts:245-261`) already
   idles on stdin until that line, and exits on its own when stdin closes with no program (the `spawn-ready` row of
   `plugins/codemode/bench/spawn.ts` relies on this).
2. The command line depends only on `nodePath`, `wrapper` and `limits.maxMemoryMb`, all fixed per plugin setup
   (`plugin.ts:26-27`); per-call `timeoutMs` is applied by the parent, after the start line. So a child spawned early
   is byte-for-byte the child `execute` would spawn.
3. Cost: ≈90 ms median on the M1 Pro, all of it the child's boot ([bench/codemode-spawn](../../bench/codemode-spawn/README.md)).
4. Plugin `setup` runs in a kernel-provided `Scope` (`packages/kernel/src/plugin.ts:20`) that closes on unload and after
   a hot-reload swap: the natural owner.

## Design calls

1. **One child, used once.** The warm child is claimed by exactly one program and never reused: isolation between
   programs is unchanged (README Open 4's objection was reuse, not pre-spawning). After a claim a replacement starts in
   the background.
2. **Setting** `codemode.prestart: boolean`, default `false` (Writing plugins rule 1: costs an idle process). Description:
   "Keep one sandbox process started and idle, so the next program skips the process start (about 90 ms). Costs one
   idle Node process while code mode is loaded. Default off." No count knob: one slot; a pool size waits for a measured
   need (record in plans/31).
3. **Eager start.** When `prestart` is on, setup starts the first child immediately (not on first `code.run`, which would
   leave the first program cold; not on `toolcall_start`, which needs a streaming hook we do not have).
4. **Build, not adopt `effect/Pool`.** `Pool.get` blocks until an item is free and recycles items; we need a non-blocking
   "take if ready, else cold-spawn" of single-use items. A `SynchronizedRef<'empty' | 'starting' | Ready>` in a new
   `prestart.ts` (~60 lines) is smaller than bending Pool. Say this in the change body.
5. **Owner lifecycle (golden rule 13).** Each warm child lives in its own `Scope.fork(setupScope)`; claiming moves
   ownership to the program (its scope is closed by the program's finalizer, which kills the child as today). Unload,
   reload or runtime dispose closes the setup scope and kills an unclaimed child. If the parent dies without finalizers
   (SIGKILL), the child's stdin hits EOF and it exits: nothing outlives its owner in either case.
6. **Health.** A claimed child whose `isRunning` is false (crashed or killed while idle) is dropped and the program
   cold-spawns; no retry loop. A failed background spawn leaves the slot `empty` with a `sandbox prestart` span error;
   the next claim tries again. The cold path keeps today's `SandboxUnavailable` error and hint.
7. **Observability.** The `sandbox run` span gains `codemode.prestarted: boolean`; the refill is its own span
   `sandbox prestart` (pid only). That is how a user sees it in `mao traces`; no new operation.
8. **Tests do not measure time** (AGENTS.md toolchain 7): they prove claim, refill, isolation and cleanup through pids;
   speed and idle memory live only in the bench.

## Slices (landing order)

### 1. `refactor(codemode): split sandbox spawn from program run`

1. Files: `plugins/codemode/src/sandbox.ts` only.
2. Behaviour: extract `spawnChild: Effect<ChildProcessHandle, SandboxUnavailable, Scope>` (today's `spawner.spawn(…)` +
   error mapping, using `commandFor(limits)`) and `runOn(handle, request)` (outbox, stderr tail, reader, start line,
   timeout). `execute` = `Effect.scoped(spawnChild.pipe(Effect.flatMap(handle => runOn(handle, request))))`. No
   behaviour change.
3. Test first: none new (pure refactor); proof is `plugins/codemode/test/sandbox.system.test.ts` and
   `wrapper.system.test.ts` green before and after, each run as a single file.

### 2. `feat(codemode): keep one pre-started sandbox child behind codemode.prestart`

1. Files: `plugins/codemode/src/prestart.ts` (new), `sandbox.ts` (`SandboxOptions.prestart`, claim in `execute`, span
   attribute, internal `prestarted: Effect<Option<number>>` = idle child pid for tests/bench, not exported from
   `index.ts`), `contracts.ts` (`prestart` in `CodemodeSettings` with the description above), `plugin.ts`
   (`makeSandbox({ …, prestart: settings.prestart ?? false })`), `test/prestart.system.test.ts` (new),
   `features.json` (feature `prestart`, settings `["codemode.prestart"]`, proof = the tests below), README (What it
   provides settings list, Design decision 9, Open 4 rewritten), then `node --run regen` and inspect its diff.
2. Failing-first test `plugins/codemode/test/prestart.system.test.ts` (system: real processes; one shared sandbox per
   `describe` where possible), written before `prestart.ts` exists:
   1. "with prestart on, an idle child is waiting before the first program and a new one replaces it after a claim":
      `makeSandbox({ prestart: true })` in a test scope → await `prestarted` until `Some(pidA)` (wait on the slot's
      ready `Deferred`, no sleep) → `execute({ code: 'return 1' })` is `ok` → `pidA` is not alive (`ps -p` exits 1)
      → next `prestarted` is `Some(pidB)`, `pidB !== pidA`.
   2. "with prestart off (the default), no child exists until a program runs": `prestarted` stays `None` before and
      after one `execute`.
   3. "programs on pre-started children do not share state": program 1 sets `globalThis.leak = 1`, program 2 returns
      `typeof globalThis.leak` → `'undefined'`.
   4. "an idle child that died is skipped and the program still runs": kill `pidA` with `kill -9` through the spawner,
      `execute` is `ok`, the span/outcome path did not use it.
   5. "closing the owner scope kills the idle child": open a `Scope`, build the sandbox in it, read `pidA`, close the
      scope, `ps -p pidA` exits 1. Then the plugin-level variant through `test/harness.ts` (`codemode({ prestart: true })`,
      dispose the runtime) so the kernel setup scope is proven to be the owner.
   6. "an idle child exits when its parent's pipe closes": spawn the runner command directly, close stdin without a
      start line, `exitCode` is 0 (the SIGKILL-of-parent case).
   All six fail before the change (unknown option / `prestarted` missing) except 6, which pins existing runner
   behaviour the design relies on: say so in the test name's describe.
3. Behaviour (`prestart.ts`): `makePrestart({ spawn })` in the setup scope → state `empty | starting | ready({ handle,
   scope })`; `fill` (forked into the setup scope) moves `empty → starting → ready` and completes a `Deferred`; `claim`
   atomically takes `ready` (sets `empty`, forks `fill`), checks `handle.isRunning`, returns `Option<{handle, scope}>`;
   `starting` or `empty` → `None` (cold spawn; concurrent programs never wait on the slot). `execute` with a claimed
   child adds `Scope.close(child.scope)` as a finalizer and calls `runOn`.
4. UX references: none visible beyond the setting row; settings copy follows DSH/VS Code style (one sentence, default
   last). The setting appears in Settings and `mao config` through the existing builtin `config: CodemodeSettings`.

### 3. `perf(codemode): bench a pre-started sandbox against a cold start, with its idle memory`

1. Files: `bench/codemode-prestart/main.ts` + `README.md` (new); link from `bench/codemode-spawn/README.md` and
   `plugins/codemode/README.md` Measured; `plans/17-verification-debt.md` E2 row (add the warm number);
   `plans/work/r19-research.md` decision row 4 gets "landed: <change id>"; `plans/31-deferred.md` row "codemode
   prestart pool size > 1 and speculation (r19 §10 item 2)".
2. Behaviour: `node bench/codemode-prestart/main.ts [--runs 20] [--json]`, 2 warmups, rows (median / p95 / min / max,
   `execute` call → outcome, program `return 1`):
   1. `cold` — `makeSandbox()` (prestart off).
   2. `prestarted` — `makeSandbox({ prestart: true })`, awaiting the refill `Deferred` between runs (the claim path).
   3. `back-to-back` — prestart on, no wait: shows what a burst of programs gets when the refill has not finished.
   4. `idle memory` — `Samples.sampleTree(pid)` from `bench/memory/sample.ts` on the idle child, 5 samples:
      footprint and RSS MB (macOS `footprint`; RSS elsewhere).
   Prints the host line (CPU, OS, Node, load average), like `bench/codemode-spawn`.
3. Test first: none (benches are scripts; AGENTS.md "Performance: measure first"). Run once locally (one script,
   rule 15 allows it) at a quiet moment and record the load average; cachyos numbers are out of scope.
4. The change description carries before/after medians and the idle footprint verbatim; the README states the default
   stays off until an eval shows a turn-level win (r19 decision: "off until a bench shows the win" → the owner decides
   the default from these numbers; do not flip it in this change).

## Checks per slice (rule 15: single files locally)

1. `pnpm exec vitest run plugins/codemode/test/prestart.system.test.ts` (and `sandbox.system.test.ts`,
   `wrapper.system.test.ts` one at a time for slice 1).
2. The whole plugin once, remote: `…/remote-test.sh <workspace> pnpm exec vitest run plugins/codemode`.
3. `node --run typecheck`, `node --run lint:changed`, `node --run fmt:check`, `node --run regen -- --check`,
   `node --run features:check`, `node --run lint:unused`; `packages/transport/test/no-node-imports.test.ts` (the new
   file imports no `node:*`).
4. Before finishing: `jj git fetch`, rebase onto `main@origin`, `jj log -r 'conflicts()'` empty, empty `@`.

## Risks

1. A warm child under `wrapper: sandbox-exec …` holds the same profile: fine, same command. Under a wrapper that cannot
   start, the background spawn fails every claim; the span error names it and `code.run` still returns today's hint.
2. Idle cost ~40 MB (r19 estimate, unmeasured): the bench replaces this estimate; until then the README says `⚠`.
3. Settings change while a child is idle: hot reload builds a new generation (new child) before the old scope closes
   (make-before-break), so for a moment two idle children exist; acceptable, bounded to one swap.
