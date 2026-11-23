# PoC: durability

Proves **P04 (durable, correct execution)** from [plans/05-execution-durability.md](../../plans/05-execution-durability.md): a durable agent run survives `kill -9`, resumes in a new process without repeating committed side effects, waits for a human approval across restarts, can be cancelled, and refuses to silently resume on different plugin behavior.

## What it proves

| Scenario                                                                      | Test                                                      | Result                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kill -9` after side effect A committed, before B; restart in another process | `durability.test.ts` › kill -9 after side effect A…       | A runs once, B runs, run `completed`                                                                                                                                                              |
| `kill -9` after the side effect, **before** its journal commit                | › kill -9 between a side effect and its journal commit…   | A re-executes, sees its idempotency key in the file, `reconciled`; no duplicate line                                                                                                              |
| Approval wait survives restart; signal delivered by another process           | › an approval wait survives restart…                      | `waitingApproval` persisted; early resume does nothing; duplicate signal id deduped; resume completes                                                                                             |
| Plan pinning across restart                                                   | › a run pinned to plugin versions refuses…                | resume with `agent-basics@2.0.0` fails with the kernel `PlanDrift { added: [agent-basics@2.0.0], removed: [agent-basics@1.0.0] }` before anything runs; `acceptDrift: true` re-pins and completes |
| Cancellation                                                                  | › cancellation takes effect at the next activity boundary | `cancelled`, no side effect, resume stays `cancelled`                                                                                                                                             |
| Rejected approval                                                             | › a rejected approval fails the run…                      | `failed` with the reason, tool never runs                                                                                                                                                         |
| Fencing                                                                       | › a superseded driver cannot commit                       | stale claim epoch → `StaleEpoch`                                                                                                                                                                  |
| Plan identity                                                                 | `plan identity` › …                                       | the stored pin is the kernel identity; a guard-only plugin added is drift, see [Plan identity](#plan-identity)                                                                                    |
| Spike: same scenarios on `effect/workflow` + sqlite                           | `workflow-spike.test.ts` (4 tests)                        | crash-skip, crash-between-commit duplicates, cross-process approval, durable interrupt all pass                                                                                                   |

## How to run

```sh
pnpm exec vitest run poc/durability                              # 12 tests, both backends
node --disable-warning=ExperimentalWarning poc/durability/bench.ts   # numbers below
# by hand: one JSON command per stdin line, run concurrently; events come back tagged with the command id
echo '{"id":"1","db":"/tmp/j.sqlite","command":"start","runId":"r1","prompt":"build, deploy","file":"/tmp/out.txt"}' | node poc/durability/src/run-worker.ts
echo '{"id":"2","db":"/tmp/j.sqlite","command":"signal","runId":"r1","signalKind":"approve"}' | node poc/durability/src/run-worker.ts
echo '{"id":"3","db":"/tmp/j.sqlite","command":"resume","runId":"r1"}' | node poc/durability/src/run-worker.ts
```

### Test layout

Each test file boots **one** real child process (`crashWorker` in [`test/worker-process.ts`](test/worker-process.ts)), shared through an `@effect/vitest` `layer`. It sends every cross-process scenario to the worker's stdin at once (crash before B, crash after A's side effect, park on approval), each on its own journal file, and SIGKILLs the process once every scenario reached its crash point. Each test then recovers its journal in the test process with a fresh kernel (or workflow engine) and a fresh sqlite connection: the process that wrote the journal and the one that resumes it are different OS processes, and the writer died without finalizers. Scenarios that do not need a second process (plan drift, cancellation, rejection, fencing, durable interrupt) run in-process. No test sleeps: cancellation holds the plan model call on a `Deferred` gate, and the workflow worker reports a parked run when `DurableDeferred.await` suspends instead of timing out `execute`.

## Design

```
runs.start / runs.resume / runs.signal      (operations, impl by plugin `durable-runs`)
        │
        ▼ kernel.invoke(runs.drive, { runId }, { pin: stored PinRef })  — kernel refuses with PlanDrift; nested calls inherit the pin
   ┌─────────────┐  activity(key, op, input):
   │ XState v6   │    journal hit  → decode result, skip
   │ run machine │    journal miss → drain signals → kernel.invoke(op) → commit(key, result, epoch)
   └─────────────┘
        │ persisted snapshot (JSON) per transition
        ▼
   SqlClient journal (@effect/sql-sqlite-node): runs(snapshot, pin_identity, pin_plugins, epoch) · activities(run_id,key) · signals(run_id,signal_id)
```

1. [`run-machine.ts`](src/run-machine.ts): XState v6 machine `queued → running ⇄ waitingApproval → completed | failed | cancelled`, schemas from Effect Schema via `Schema.toStandardSchemaV1`. Each transition restores the actor from JSON, sends one event, persists, stops ("backend workflow" pattern from the xstate docs). The machine owns legality: `approve` while `running` or `cancel` after `completed` is rejected and not persisted, which makes re-applying a signal after a crash harmless.
2. [`journal.ts`](src/journal.ts): three tables, WAL, on the `SqlClient` in context. Every write is **fenced** on the claim epoch (`UPDATE … WHERE epoch = ? RETURNING` / `INSERT … SELECT … WHERE epoch = ? RETURNING`; no returned row → `StaleEpoch`), so a driver superseded by a newer resume cannot commit.
3. [`durable-runs.ts`](src/durable-runs.ts): the driver. `runs.start` stores `kernel.pin`'s `{ identity, plugins }` on the run row; `runs.start`/`runs.resume` invoke the internal `runs.drive` operation with that `PinRef`, so the kernel fails with `PlanDrift` before the drive claims the run, and every activity the drive invokes inherits the pin through `CurrentPin`. `runs.drive` carries `version: durable-run@<machine version>`, so a lifecycle machine change is part of the identity. Activities are keyed `model:plan`, `tool:<step>`, `model:summary`, `approval:<tool>`; the tool receives `idempotencyKey = <runId>/<key>`.
4. [`agent-plugins.ts`](src/agent-plugins.ts): stubbed `models.invoke` and a real `tools.execute` (append a line to a file, prefixed with its idempotency key, so a re-execution reconciles instead of duplicating), plus an `admit` guard that returns `Ask` for `deploy` without an approver. `ApprovalRequired` from the kernel is what parks the run: the approval policy is an ordinary plugin guard, not run-engine logic.
5. [`run-worker.ts`](src/run-worker.ts): one kernel per command, commands read as JSON lines from stdin ([`worker-events.ts`](src/worker-events.ts)). The test-only [`crash-points`](src/crash-points.ts) plugin is an `around` contribution in band `outermost` that reports each tool call and blocks before/after a given one so the test can SIGKILL at an exact point; the in-process restarts reuse it to record tool calls.

## Measured (Apple M4, Node 24.11.1, `bench.ts`)

`node:sqlite` columns: 2026-11-23, raw `DatabaseSync`, `node:fs`, `parseArgs`. Effect platform columns: same day after the migration to `SqlClient` + `FileSystem` + `effect/cli`, two runs, **load average 16–19** (other agents running), so process-level numbers are noisy and not like-for-like.

| Measurement                                                             | `node:sqlite`                          | Effect platform (run 1 / run 2)                 |
| ----------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------- |
| journal append (`commitActivity`, fenced insert), `synchronous=FULL`    | p50 37.2 µs, p99 264.8 µs (n=5000)     | p50 49.3 / 51.5 µs, p99 270.2 / 304.2 µs        |
| journal append, `synchronous=NORMAL`                                    | p50 13.0 µs, p99 138.3 µs (n=5000)     | p50 21.0 / 20.9 µs, p99 139.4 / 154.5 µs        |
| plain `kernel.invoke` (direct plan)                                     | p50 0.5 µs, p99 6.8 µs                 | p50 0.5 / 0.6 µs, p99 3.4 / 2.9 µs              |
| durable activity, first run (lookup + invoke + encode + fenced commit)  | p50 43.1 µs, p99 227.6 µs              | p50 54.5 / 59.5 µs, p99 312.1 / 362.3 µs        |
| durable activity, replay (lookup + skip)                                | p50 2.5 µs, p99 16.1 µs                | p50 5.4 / 5.5 µs, p99 39.0 / 57.5 µs            |
| custom journal, end to end in a fresh process                           | 226 ms boot, **≈0.06 ms per activity** | 515 / 564 ms boot, ≈1.15 / 0.59 ms per activity |
| `effect/workflow` (ClusterWorkflowEngine + SingleRunner + sqlite), same | 241 ms boot, **≈0.69 ms per activity** | 655 / 542 ms boot, ≈1.75 / 2.43 ms per activity |
| full suite `vitest run poc/durability`                                  | 12 tests, ≈12 s                        | 12 tests, ≈21 s                                 |

After the test speed pass (one child per test file, in-process restarts, no 3 s suspend timeout), same machine at load average ≈16: `vitest run poc/durability` reports Duration ≈0.95 s, 12 tests. `bench.ts` at load ≈15.5, workers on subpath imports without `effect/cli`: custom journal 224 ms boot, ≈0.45 ms per activity; `effect/workflow` 281 ms boot, ≈1.33 ms per activity (a bare `node -e 0` takes ≈0.3 s at that load).

The in-process journal rows are single-threaded and less load-sensitive: `SqlClient` adds ≈8–12 µs per statement over raw `DatabaseSync` (statement compile, semaphore, span). Process boot and per-activity process numbers need a re-run on an idle machine before drawing conclusions; the `effect/cli` + platform imports plausibly add part of the boot cost.

Durability costs ~50 µs per activity on the journal, against model calls in the hundreds of milliseconds: negligible at run/turn/activity granularity, and confirms the plan's default of not persisting every operation call (a plain invoke is ~80× cheaper).

## Plan identity

Adopted from the kernel (the prototype `src/plan-identity.ts` is deleted). A run stores the `PinRef { identity, plugins }` that `kernel.pin` returns: `identity` is the kernel's content address of every loaded plugin `id@version` and operation `id@version`, the same in any process with the same plugins, so a resume in a new process after kill -9 runs without drift (the three crash tests). A different plugin set fails with the kernel `PlanDrift { expected, actual, added, removed }`; `runs.resume { acceptDrift: true }` re-pins on the current plugins.

Trade-off against the prototype: the prototype hashed only non-`admit` steps of the operations a run uses, so adding a guard plugin was not drift (guards come from the current generation). The kernel identity covers every plugin, so adding or upgrading any plugin, guard-only or unrelated, is drift; the `plan identity` test pins that behavior (`audit-guard@1.0.0` added → `PlanDrift`). See proposed change 1.

## Spike: `effect/workflow` as the backend

[`workflow-spike/agent-run.ts`](src/workflow-spike/agent-run.ts) runs the same scenario with `Workflow`, `Activity`, `DurableDeferred` on `ClusterWorkflowEngine.layer` + `SingleRunner.layer({ runnerStorage: 'memory' })` + `SqliteClient.layer` from `@effect/sql-sqlite-node`. `WorkflowEngine.layerMemory` is in-memory only and cannot survive a restart; the sqlite route needs the cluster engine.

Fit (all verified by `workflow-spike.test.ts`):

1. kill -9 after A committed → restart skips A, completes. Activity results are memoized in `cluster_messages`/replies.
2. A `DurableDeferred` token is computable from the payload (`tokenFromPayload`), so another process completes the approval; the run resumes on the next process.
3. `interrupt` is recorded durably and applied when the run next replays (`Complete:Failure`, later tools never run).
4. Free extras the custom journal lacks: `DurableClock`, compensation (`withCompensation`), child workflows, `Activity.retry`, deterministic execution ids.

Gaps:

1. **Same at-least-once gap**: a crash between the side effect and the activity reply duplicates it (test 2 asserts `A, A, B`). Activities must use `Activity.idempotencyKey` and a reconciling tool, exactly like the journal.
2. **No plan pinning.** Replay with changed workflow code or plugin versions silently re-keys or misaligns activities. Plan identity must be added on top (store it in the payload or an annotation and check before `execute`).
3. **No lifecycle view.** `poll` returns `Suspended` / `Complete(exit)`: it cannot distinguish waiting-for-approval from waiting-for-clock, nor cancelled from failed without inspecting the cause. The XState snapshot would still be needed for UI/explain.
4. **Replay semantics leak.** Non-activity code in the workflow body re-runs on every replay (the `waiting-approval` event printed twice). Fine once known; a footgun for plugin authors who see an Effect and assume it runs once.
5. **Cost:** ≈0.69 ms per activity vs ≈0.06 ms (11×) on the idle `node:sqlite` run, still negligible next to a model call. Process boot is about the same.
6. API stability: in 4.1.5 the import path is the stable `effect/workflow` subpath, but every symbol is tagged `@stability unstable`. The plan doc still says `effect/unstable/*`; update it.

**Recommendation:** keep `runs.*` as backend-neutral operations (done here) and treat `effect/workflow` on the cluster sqlite engine as a credible default backend (`CANDIDATE`; the spike now runs on the real `@effect/sql-sqlite-node`). Either way, the XState lifecycle snapshot and the content-addressed plan identity stay above the backend: neither backend provides them.

## Platform

No `node:*` imports outside `bench.ts` (exempt). Library code takes Effect services from context; the entry points (`run-worker.ts`, `workflow-worker.ts`) import the platform-node subpaths they need, provide `NodeServices.layer` + `NodeCrypto.layerDigest` once and run through `NodeRuntime.runMain`; tests provide the same layers per test.

| Need                     | Effect service                                                                  | Where                              |
| ------------------------ | ------------------------------------------------------------------------------- | ---------------------------------- |
| Journal / workflow store | `SqlClient` (`effect/sql`) via `SqliteClient.layer` (`@effect/sql-sqlite-node`) | `journal.ts`, `agent-run.ts`       |
| Tool file append         | `FileSystem`                                                                    | `agent-plugins.ts`, `agent-run.ts` |
| Worker commands          | JSON lines on `Stdio.stdin`, decoded with Effect Schema                         | `worker-events.ts`, both workers   |
| Spawn + `kill -9`        | `ChildProcess` (`effect/process`), `handle.kill({ killSignal: 'SIGKILL' })`     | `test/worker-process.ts`           |
| Temp dirs, paths         | `FileSystem.makeTempDirectoryScoped`, `Path`                                    | tests                              |

Plugins that need a service (`agentPlugin` → `FileSystem`, `durableRunsPlugin` → `SqlClient`) require it in `setup`; the entry point provides it once to `makeKernel`/`layer` (adopted; they were Effects capturing the service before). Mixed plugins need an explicit type argument, `makeKernel<PluginServices>([...])`, see proposed change 2. `NodeCrypto.layerDigest` is only provided for the `effect/workflow` spike now.

Effect platform gaps found:

1. `ChildProcessHandle.exitCode` fails with a `PlatformError` on a signal death; the signal name only lives in the cause message (`Process interrupted due to receipt of signal: 'SIGKILL'`). `test/worker-process.ts` parses it.
2. `NodeRuntime.runMain` does not exit on success, and the cluster runner leaves timers, so `workflow-worker.ts` exits from a custom `teardown`.
3. `Workflow.execute` waits past `Suspended` replies, so a caller cannot await "parked". [`agent-run.ts`](src/workflow-spike/agent-run.ts) completes a `Deferred` from `onInterrupt` around `DurableDeferred.await` when `WorkflowInstance.suspended` is set, then waits for `poll` to report the stored `Suspended` reply.

## DX notes

1. XState v6 + Effect Schema works through `Schema.toStandardSchemaV1`; a generic wrapper `<S extends Schema.Top>` fails typing (`DecodingServices` must be `never`), so call it inline.
2. XState v6 `actor.send` silently ignores illegal events. Detect rejection by snapshot identity (`after !== before`), which is documented (`isUnhandled`).
3. `xstate/durable` (`createDurable`) exists in 6.0.0-beta.5 and is the closest XState analogue to a workflow engine. Not used: the run is driven by Effect, and XState only needs persisted lifecycle state.
4. Kernel `ApprovalRequired` maps cleanly onto a durable wait. The approver must be passed back in the input (`approvedBy`) so the guard can allow the re-invocation, and the approval is journaled as its own activity so it survives restart.
5. `Effect.never` holds no timer: a worker blocked on it lets Node exit by itself ("unsettled top-level await"), racing the test's SIGKILL. Crash points sleep instead.
6. ~~Inner `kernel.invoke` calls must pass `{ pin }` by hand.~~ Adopted: `runs.drive` is invoked pinned and its activities inherit the pin through `CurrentPin`.

## Limitations

1. No scheduler or lease: after a signal or crash, _someone_ must call `runs.resume`. Fencing via epochs prevents a stale driver from committing, but does not stop it from performing a side effect first; leases plus reconciliation would.
2. Cancellation is cooperative at activity boundaries; an in-flight activity is not interrupted.
3. Snapshot save and activity commit are separate statements, not one transaction. Replays tolerate it because machine transitions reject repeats, but a single transaction is cleaner.
4. Tool reconciliation scans the whole file: fine for a PoC, O(n).
5. `synchronous=FULL` on macOS uses `fsync`, not `F_FULLFSYNC`, unless `PRAGMA fullfsync` is set: kill -9-safe, not proven power-loss-safe.
6. Timers, retries, compensation and nested runs are not exercised on the custom journal.
7. The model is a stub; streaming model output is not journaled.

## Recommended kernel and plan changes

Adopted from the kernel: content-addressed plan identity (`GenerationInfo.identity`), pin by identity with a typed `PlanDrift` instead of a silent fallback, pin propagation (`CurrentPin`), plugin setups requiring services, `NoInfer` inputs (`as const` dropped from `runs.signal` calls).

Still proposed:

1. **Guards out of the pinned identity.** The `DECIDED` rule says guards come from the current generation, yet a guard-only plugin change is drift for a pinned run. Either hash only non-`admit` contributions (the prototype's choice) or let a plugin mark itself `guardOnly`.
2. **`makeKernel` / `layer` should union plugin services.** `makeKernel([agentPlugin(), durableRunsPlugin()])` with `Plugin<FileSystem>` and `Plugin<SqlClient>` fails to infer `R`; a `<const P extends ReadonlyArray<Plugin<any>>>` signature returning `ServicesOf<P[number]>` would infer it.
3. **`PlanDrift` recovery path.** The kernel error has no `recovery` text; the PoC moved it into the `runs.resume` description. A `recovery` field (or an operation id to call) would keep the error self-explaining at every boundary.
4. **Plan:** in [05-execution-durability.md](../../plans/05-execution-durability.md), Effect Workflow and Cluster are importable from `effect/workflow` / `effect/cluster` in 4.1.5, still API-unstable. Answer open question 4 ("plugin removed"): `PlanDrift` with a recovery path (reinstall the pinned versions or accept drift) is the proposed default.
