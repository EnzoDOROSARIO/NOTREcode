# @maocode/runs

Durable runs: a run body survives crashes and restarts, skips the activities it already committed, waits for human approvals across processes, can be paused, cancelled and retried, and refuses to resume on different plugins unless asked. Replaces the retired [`poc/durability`](../../poc/README.md#proofs-of-concept) spike (custom journal backend).

## What it provides

| Export                                                | What                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runsPlugin(options?)`                                | The engine plugin (`runs@0.2.0`). Setup requires `SqlClient` and migrates its tables with `migrate({ plugin: 'runs' })`. `pollInterval` (default `1 second`) is how often `runs.watch` re-reads events other processes wrote; this process's writes wake watchers at once.                                     |
| `runKind({ kind, description, input, output, run })`  | Registers a run kind from another plugin's setup (e.g. the agent loop registers `agent.turn`). Returns contributions: an `impl` of the internal `runs.body` matched on the kind, and a `finalize` on `runs.kinds`.                                                                                             |
| `activity(name, effect, { output, idempotencyKey? })` | A journaled step inside a body. Replays return the committed result; otherwise pending signals apply first, then the effect runs and its result is committed. `effect` may be a function of `{ idempotencyKey }` (default `<runId>/<name>`).                                                                   |
| `awaitApproval(reason, { key?, onReject? })`          | Persists an approval wait and suspends the run; `runs.approve` from any process resumes it and this returns `{ by }`. With `onReject: 'return'` a rejection returns `{ _tag: 'Rejected', by, reason? }` and the body keeps running; the decision is journaled, so a replay returns it instead of asking again. |
| `recoverRuns({ concurrency? })`                       | Calls `runs.recover`; the runtime forks it at boot.                                                                                                                                                                                                                                                            |
| `RunScope`, `RunControl`, schemas and errors          | Contracts for bodies and transports (`RunSummary`, `RunDetail`, `RunEvent`, `RunState`, `PendingApproval`, `ApprovalDecision`, `RunNotFound`, `UnknownRunKind`, `RunStateConflict`, `RunBodyFailed`, `JournalError`, `StaleEpoch`, …).                                                                         |

### Operations

| Id                             | Kind         | What                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs.start`                   | mutation     | `{ kind, input, threadId?, runId? }`; validates the kind against `runs.kinds`, pins the plan, drives until completed, failed or parked. Idempotent on `runId`.                                                                                                                                              |
| `runs.resume`                  | mutation     | `{ runId, rePin? }`; after a crash or restart, or to continue a paused run. `PlanDrift` unless `rePin: true`.                                                                                                                                                                                               |
| `runs.retry`                   | mutation     | `{ runId, rePin? }`; a `failed` run replays: committed activities skip, the failed one runs again, a rejection that failed the run is asked again.                                                                                                                                                          |
| `runs.pause`                   | mutation     | Pauses a running run at its next activity boundary.                                                                                                                                                                                                                                                         |
| `runs.cancel`                  | mutation     | Parked runs cancel at once; a running one at its next boundary. Idempotent.                                                                                                                                                                                                                                 |
| `runs.approve` / `runs.reject` | mutation     | Answer the pending approval (`approval?` defaults to it, `reason?` on reject). One signal per wait, so redelivery returns `recorded: false`. The approver is the calling participant. A body that waits with `onReject: 'return'` keeps running after a rejection; otherwise the run fails with the reason. |
| `runs.get` / `runs.list`       | query        | Detail (input, output, pin, committed activities) / summaries filtered by states, kind, thread.                                                                                                                                                                                                             |
| `runs.watch`                   | subscription | Lifecycle and activity events of one run or all runs; `after: <cursor>` resumes without gaps or repeats.                                                                                                                                                                                                    |
| `runs.kinds`                   | query        | Registered run kinds.                                                                                                                                                                                                                                                                                       |
| `runs.recover`                 | mutation     | Resumes runs left `queued`/`running`; reports drifted runs instead of re-pinning them.                                                                                                                                                                                                                      |
| `runs.drive`, `runs.body`      | mutation     | Internal: the pinned drive and the kind registry.                                                                                                                                                                                                                                                           |

## Usage

```ts
import { definePlugin, invoke, layer } from '@maocode/kernel'
import { activity, awaitApproval, recoverRuns, runKind, runsPlugin, runsStart } from '@maocode/runs'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, Layer, Schema } from 'effect'

const deployPlugin = definePlugin({
  id: 'deploy',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'deploy',
      description: 'Builds, asks a human, ships.',
      input: Schema.Struct({ ref: Schema.String }),
      output: Schema.Struct({ url: Schema.String }),
      run: input =>
        Effect.gen(function* () {
          const build = yield* activity('build', ({ idempotencyKey }) => invoke(ciBuild, { ref: input.ref, idempotencyKey }), { output: BuildResult })
          yield* awaitApproval(`ship ${build.artifact}?`)
          return yield* activity('ship', ({ idempotencyKey }) => invoke(ciShip, { artifact: build.artifact, idempotencyKey }), { output: ShipResult })
        }),
    }),
  ),
})

// The SqlClient layer must outlive the kernel: provide it to the kernel layer, not to a one-shot makeKernel effect.
const program = Effect.gen(function* () {
  yield* Effect.forkChild(recoverRuns())
  const run = yield* invoke(runsStart, { kind: 'deploy', input: { ref: 'main' } }) // → waitingApproval
})
program.pipe(Effect.provide(layer([runsPlugin(), deployPlugin]).pipe(Layer.provide(node({ filename: 'maocode.sqlite' })))))
```

## Design (carried from the retired spike)

1. **XState v6 lifecycle, Effect activities.** `queued → running ⇄ waitingApproval | paused → completed | failed | cancelled`, with `failed → running` on retry. Each transition restores the actor from the persisted JSON, sends one event, persists and stops. The machine owns legality, so re-applying a signal after a crash is harmless.
2. **Journal on `SqlClient`.** `runs` (snapshot, denormalized state, pin, claim epoch, output), `run_activities`, `run_signals`, `run_events`. Every drive write is fenced on the claim epoch (`… WHERE epoch = ? RETURNING`; no row → `StaleEpoch`). Snapshot + lifecycle event and activity result + `committed` event are each one transaction (limitation 3 from the spike fixed).
3. **Pins from the kernel.** `runs.start` stores `kernel.pin`'s `PinRef`; `runs.drive` is invoked with it, so the kernel refuses with `PlanDrift` before anything runs, and every nested call inherits the pin. `runs.drive`'s version names the machine, so a lifecycle change is drift too; the machine's `migrate` then upgrades a snapshot from the previous version when a bump kept the context shape compatible (v2 → v3 only adds the optional rejection mode to a wait). An explicit resume/retry probes the pin (a pinned `runs.kinds` call) before it changes state.
4. **Registry through the kernel.** A run kind is an `impl` of `runs.body` matched on `matchKey = kind`, so kinds are part of the pinned plan and two plugins registering the same kind is an `ImplConflict`. The body gets its `RunScope` from a fiber reference set by `runs.drive`.
5. **At-least-once activities.** A crash between a side effect and its commit re-runs it with the same idempotency key; side effects must reconcile on it (the system test proves `A:reconciled`, no duplicate line).
6. **Signals are rows.** Approve/reject/cancel/pause are recorded with a deterministic id (`approve:<key>:<wait number>`, `cancel`) and applied at activity boundaries, at a wait, or at once when the run is parked. `awaitApproval` drains signals right after persisting the wait, so an approval racing the suspension is not lost. An approval, and a rejection the body asked to handle (`onReject: 'return'`), are journaled as an activity under the wait key: a replay returns the same decision instead of asking again, and a redelivered signal settles nothing twice. A rejection the body did not ask to handle still fails the run, and `runs.retry` asks again.
7. **One driver per run in a process** (a semaphore per run); across processes the claim epoch fences a superseded driver.
8. **A parked run keeps its generation alive.** `runs.start` holds the kernel `Pin` while the run waits for approval or
   is paused, and releases it when the run moves on (completed, failed, cancelled, or driven again). A hot reload while
   a run waits therefore does not turn its approval into `PlanDrift`: the approval drives it on the plugins it started
   with, and new calls use the new generation. Across a restart the old generation is gone, so `PlanDrift` and
   `runs.resume { rePin: true }` remain the path there. The held pins outlive generations (they belong to the
   `runsPlugin()` value, not to one setup).

Tests: `test/runs.test.ts` restarts in-process (new kernel, same sqlite file): skip-committed with boot recovery, approval across restart, reject + retry, a returned rejection that continues the run (with and without a reason, replayed by `runs.retry`), cancel (in flight and parked), pause/resume, PlanDrift/rePin, retry of a failed activity, watch with cursor resume, kind validation and the encoded boundary, epoch fencing. `test/crash.system.test.ts` shares one child process (`test/run-worker.ts`) killed with SIGKILL at two crash points. The removed `poc/durability` spike's scenarios moved here.

## Open

1. **No lease.** After a crash someone must resume (`recoverRuns` at boot). `runs.recover`/`runs.resume` take over a `running` run even if another live process still drives it; fencing stops the old driver from committing, not from performing its in-flight side effect.
2. **Pin covers every plugin.** Adding a guard-only or test plugin is drift (the tests boot the same plugin set on both sides of a restart). Kernel change wanted: guards (or plugins marked `guardOnly`) out of the pinned identity.
3. Cancellation and pause are cooperative at activity boundaries; an in-flight activity is not interrupted.
4. A signal for a parked run that arrives while another call in this process holds the run's lock waits for that call (e.g. a cancel racing an approve-triggered drive).
5. `approve` on drifted plugins records the approval, moves the run to `running` and fails with `PlanDrift`; `runs.resume { rePin: true }` (or reinstalling the pinned versions) continues it.
6. No `skip` of a failed activity: the engine cannot synthesize a typed result. A body can catch and decide.
7. Bodies are expected to be sequential and deterministic (approval keys default to call order); parallel activities in one body are not tested.
8. `runs.watch` sees other processes' events by polling; the per-run lock map is never pruned; `runs.recover` reads at most 1000 stranded runs per call.
9. Timers, compensation and nested runs are not implemented; `effect/workflow` stays the `CANDIDATE` backend from the retired spike.
