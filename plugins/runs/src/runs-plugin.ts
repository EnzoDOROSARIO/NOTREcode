import { contribute, CurrentInvocation, definePlugin, Kernel, type Pin, type PinRef } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { type Duration, Effect, Option, PubSub, Schema, Semaphore, Stream } from 'effect'
import { ApprovalDecision } from './approval.ts'
import {
  type RecoveryReport,
  RunNotFound,
  RunStateConflict,
  RunSuspended,
  type RunDetail,
  type RunSummary,
  runsApprove,
  runsBody,
  runsCancel,
  runsDrive,
  runsGet,
  runsKinds,
  runsList,
  runsPause,
  runsRecover,
  runsReject,
  runsResume,
  runsRetry,
  runsStart,
  runsWatch,
  UnknownRunKind,
} from './contracts.ts'
import { type Journal, makeJournal, migrations, type RunRow, type SignalRow } from './journal.ts'
import { type LifecycleView, type MachineEvent, RunLifecycle } from './run-machine.ts'
import { CurrentRunScope, type RunScopeShape } from './run-scope.ts'

/** A decision lives in the journal under its wait key. `{ value }` is the pre-decision envelope, kept so an older run can resume after rePin. */
const StoredApproval = Schema.Union([Schema.Struct({ decision: ApprovalDecision }), Schema.Struct({ value: Schema.String })])
const decodeStoredApproval = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredApproval))
const encodeDecision = Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ decision: ApprovalDecision })))
const decisionOfStored = (stored: typeof StoredApproval.Type): ApprovalDecision =>
  'decision' in stored ? stored.decision : { _tag: 'Approved', by: stored.value }

const pinOf = (row: RunRow): PinRef => ({ identity: row.pin_identity, plugins: row.pin_plugins })

const summary = (row: RunRow): RunSummary => {
  const view = RunLifecycle.read(row.snapshot)
  return {
    runId: row.run_id,
    kind: row.kind,
    threadId: row.thread_id,
    state: view.state,
    reason: view.reason,
    pendingApproval: view.pendingApproval,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const lifecycleEvent = (view: LifecycleView) => ({ _tag: 'Lifecycle' as const, state: view.state, reason: view.reason, pendingApproval: view.pendingApproval })

const conflict = (runId: string, state: RunSummary['state'], message: string) => new RunStateConflict({ runId, state, message })

/**
 * Kernel pins of runs started in this process and parked since (waiting for approval, paused). Holding the pin keeps
 * the pinned generation alive, so a hot reload while a run waits does not turn its approval into `PlanDrift`: the run
 * resumes on the plugins it started with. Outlives generations (the runs plugin's own setup runs again on each one).
 */
type ParkedPins = Map<string, Pin>

const isParked = (state: RunSummary['state']) => state === 'waitingApproval' || state === 'paused'

const makeEngine = (journal: Journal, wake: PubSub.PubSub<void>, pollInterval: Duration.Input, parkedPins: ParkedPins) => {
  const releasePin = (runId: string) =>
    Effect.suspend(() => {
      const pin = parkedPins.get(runId)
      parkedPins.delete(runId)
      return pin === undefined ? Effect.void : pin.release
    })
  /** Keeps a parked run's pin; a run that moved on (completed, failed, cancelled, running elsewhere) lets its generation close. */
  const settlePin = (row: RunRow) => (isParked(RunLifecycle.read(row.snapshot).state) ? Effect.void : releasePin(row.run_id))

  const load = (runId: string) =>
    Effect.flatMap(
      journal.loadRun(runId),
      Option.match({
        onNone: () => Effect.fail(new RunNotFound({ runId, message: `no run ${runId}; list runs with runs.list` })),
        onSome: Effect.succeed,
      }),
    )

  /** A drive's handle on one claimed run: every write is fenced on `epoch`. */
  const makeCursor = (row: RunRow, epoch: number) => {
    const runId = row.run_id
    let snapshot = row.snapshot
    const view = () => RunLifecycle.read(snapshot)

    /** Persists accepted events; a rejected one (already applied, or illegal now) changes nothing. */
    const transition = (event: MachineEvent, output?: typeof Schema.Json.Type) =>
      Effect.gen(function* () {
        const step = RunLifecycle.apply(snapshot, event)
        if (!step.accepted) return false
        yield* journal.saveSnapshot({ runId, epoch, snapshot: step.persisted, event: lifecycleEvent(step.view), output })
        snapshot = step.persisted
        return true
      })

    const decisionOf = (key: string) =>
      Effect.flatMap(
        journal.findActivity(runId, key),
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: stored => Effect.map(Effect.orDie(decodeStoredApproval(stored)), envelope => Option.some(decisionOfStored(envelope))),
        }),
      )

    const commitDecision = (key: string, decision: ApprovalDecision) =>
      Effect.gen(function* () {
        const result = yield* Effect.orDie(encodeDecision({ decision }))
        yield* journal.commitActivity({ runId, epoch, name: key, idempotencyKey: `${runId}/${key}`, result })
      })

    /** A signal for a wait that is no longer pending is consumed without effect, which makes redelivery harmless. */
    const applySignal = (signal: SignalRow) =>
      Effect.gen(function* () {
        const current = view()
        const pending = current.state === 'waitingApproval' ? current.pendingApproval : null
        if (pending !== null && pending.key === signal.payload.key) {
          if (signal.kind === 'approve') {
            if (Option.isNone(yield* decisionOf(pending.key))) yield* commitDecision(pending.key, { _tag: 'Approved', by: signal.payload.by })
            yield* transition({ type: 'approve' })
          }
          if (signal.kind === 'reject') {
            // A body that handles rejections keeps running; the journaled decision is what it reads on resume.
            if (pending.onReject === 'return') {
              const decision: ApprovalDecision =
                signal.payload.reason === undefined
                  ? { _tag: 'Rejected', by: signal.payload.by }
                  : { _tag: 'Rejected', by: signal.payload.by, reason: signal.payload.reason }
              if (Option.isNone(yield* decisionOf(pending.key))) yield* commitDecision(pending.key, decision)
              yield* transition({ type: 'rejectSoft' })
            } else {
              yield* transition({ type: 'reject', reason: signal.payload.reason ?? 'rejected' })
            }
          }
        }
        if (signal.kind === 'cancel') yield* transition({ type: 'cancel', reason: signal.payload.reason ?? 'cancelled' })
        if (signal.kind === 'pause') yield* transition({ type: 'pause' })
        yield* journal.consumeSignal({ runId, epoch, signalId: signal.signal_id })
      })

    const drain = Effect.flatMap(journal.pendingSignals(runId), signals => Effect.forEach(signals, applySignal, { discard: true }))

    const scope = (): RunScopeShape => {
      let approvals = 0
      const boundary = Effect.andThen(
        drain,
        Effect.suspend(() => (view().state === 'running' ? Effect.void : Effect.fail(new RunSuspended()))),
      )
      return {
        runId,
        lookup: name => journal.findActivity(runId, name),
        boundary,
        started: (name, idempotencyKey) => journal.appendEvent(runId, { _tag: 'Activity', name, idempotencyKey, status: 'started', error: null }),
        failed: (name, idempotencyKey, error) => journal.appendEvent(runId, { _tag: 'Activity', name, idempotencyKey, status: 'failed', error }),
        commit: (name, idempotencyKey, result) => journal.commitActivity({ runId, epoch, name, idempotencyKey, result }),
        nextApprovalKey: Effect.sync(() => `approval:${++approvals}`),
        approval: (key, reason, onReject) =>
          Effect.gen(function* () {
            const already = yield* decisionOf(key)
            if (Option.isSome(already)) return already.value
            yield* boundary
            yield* transition({ type: 'approvalRequested', key, reason, onReject: onReject === 'return' ? 'return' : null })
            // An approval delivered before the wait was persisted is applied here instead of being lost.
            yield* drain
            const decided = yield* decisionOf(key)
            if (Option.isSome(decided)) return decided.value
            return yield* new RunSuspended()
          }),
      }
    }

    return { view, transition, drain, scope }
  }

  /** Runs on the run's pin (the kernel refused with PlanDrift otherwise); every nested call inherits the pin. */
  const drive = (input: { readonly runId: string; readonly epoch: number }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const row = yield* load(input.runId)
      const cursor = makeCursor(row, input.epoch)
      const fail = (reason: string) => Effect.as(cursor.transition({ type: 'fail', reason }), Option.none<typeof Schema.Json.Type>())
      const result = yield* kernel.invoke(runsBody, { runId: row.run_id, kind: row.kind, input: row.input }).pipe(
        Effect.provideService(CurrentRunScope, cursor.scope()),
        Effect.map(Option.some),
        Effect.catchTags({
          RunSuspended: () => Effect.succeedNone,
          RunBodyFailed: error => fail(error.message),
          ResolutionError: error =>
            fail(error.kind === 'MissingImpl' ? `no plugin registers run kind ${row.kind}; install it, then runs.retry` : `${error._tag}: ${error.message}`),
          OperationDenied: error => fail(`${error._tag}: ${error.reason}`),
          ApprovalRequired: error => fail(`${error._tag}: ${error.reason}`),
          InvalidInput: error => fail(`${error._tag}: ${error.message}`),
        }),
      )
      if (Option.isNone(result)) return {}
      yield* cursor.drain
      if (cursor.view().state === 'running') yield* cursor.transition({ type: 'finish' }, result.value)
      return {}
    }).pipe(Effect.withSpan('run drive', { attributes: { runId: input.runId, epoch: input.epoch } }))

  const locks = new Map<string, Semaphore.Semaphore>()
  /** One driver per run in this process; across processes the claim epoch fences a superseded driver. */
  const exclusive = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const lock = locks.get(runId) ?? Semaphore.makeUnsafe(1)
      locks.set(runId, lock)
      return lock.withPermit(effect)
    })

  /**
   * Claims the run, applies `event` and pending signals, then drives it if it is running. `steal: false` leaves a
   * `running` run alone: another driver (here or in another process) owns it and drains signals at its next boundary.
   */
  const advance = (runId: string, request: { readonly event?: 'resume' | 'retry'; readonly rePin: boolean; readonly steal: boolean }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const row = yield* load(runId)
      const state = RunLifecycle.read(row.snapshot).state
      if (request.event === 'retry' && state !== 'failed') return yield* conflict(runId, state, `run ${runId} is ${state}; only a failed run can be retried`)
      if (RunLifecycle.isFinal(state) || (!request.steal && state === 'running')) return summary(row)
      // An explicit resume or retry on drifted plugins fails before it changes anything.
      if (request.event !== undefined && !request.rePin) yield* kernel.invoke(runsKinds, {}, { pin: pinOf(row) })
      const epoch = yield* journal.claim(runId)
      const cursor = makeCursor(row, epoch)
      if (request.event !== undefined) yield* cursor.transition({ type: request.event })
      yield* cursor.drain
      if (cursor.view().state === 'queued') yield* cursor.transition({ type: 'start' })
      if (cursor.view().state === 'running') {
        const pin = request.rePin ? yield* Effect.acquireRelease(kernel.pin, held => held.release) : pinOf(row)
        if (pin.identity !== row.pin_identity) yield* journal.repin({ runId, epoch, pin })
        yield* kernel.invoke(runsDrive, { runId, epoch }, { pin: { identity: pin.identity, plugins: pin.plugins } })
      }
      const after = yield* load(runId)
      yield* settlePin(after)
      return summary(after)
    }).pipe(Effect.scoped)

  /** After a signal: applies it at once to a parked run; a running run applies it at its next activity boundary. */
  const kick = (runId: string) =>
    Effect.gen(function* () {
      const row = yield* load(runId)
      const state = RunLifecycle.read(row.snapshot).state
      if (RunLifecycle.isFinal(state) || state === 'running') return summary(row)
      return yield* exclusive(runId, advance(runId, { rePin: false, steal: false }))
    })

  const caller = Effect.map(Effect.service(CurrentInvocation), invocation => invocation.participant.id)

  /** Approve and reject target the pending wait; the signal id names the wait, so a redelivery is recorded once. */
  const answer = (input: { readonly runId: string; readonly approval?: string; readonly kind: 'approve' | 'reject'; readonly reason?: string }) =>
    Effect.gen(function* () {
      const row = yield* load(input.runId)
      const view = RunLifecycle.read(row.snapshot)
      const key = input.approval ?? view.pendingApproval?.key
      const pending = view.state === 'waitingApproval' && key !== undefined && view.pendingApproval?.key === key
      if (!pending) {
        const settled = key !== undefined && Option.isSome(yield* journal.findActivity(input.runId, key))
        if (settled || RunLifecycle.isFinal(view.state) || view.state === 'failed') return { recorded: false, run: summary(row) }
        return yield* conflict(
          input.runId,
          view.state,
          `run ${input.runId} is not waiting for approval ${key ?? '(none)'}; read the pending approval with runs.get`,
        )
      }
      const by = yield* caller
      const payload = input.reason === undefined ? { key, by } : { key, by, reason: input.reason }
      const recorded = yield* journal.recordSignal({
        runId: input.runId,
        signalId: `${input.kind}:${key}:${view.approvalRequests}`,
        kind: input.kind,
        payload,
      })
      return { recorded, run: yield* kick(input.runId) }
    })

  const watch = (input: { readonly runId?: string; readonly after?: number }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read, so an event committed in between still wakes the watcher.
        const subscription = yield* PubSub.subscribe(wake)
        const page = (after: number) =>
          Effect.gen(function* () {
            const rows = yield* journal.events({ runId: input.runId, after, limit: 256 })
            const last = rows.at(-1)
            if (last !== undefined) {
              const events = rows.map(row => ({ cursor: row.seq, runId: row.run_id, at: row.at, event: row.body }))
              return [events, Option.some(last.seq)] as const
            }
            // Writes from this process wake at once; writes from other processes are picked up by the poll.
            yield* Effect.raceFirst(PubSub.take(subscription), Effect.sleep(pollInterval))
            return [[], Option.some(after)] as const
          })
        return Stream.paginate(input.after ?? 0, page)
      }),
    )

  const recover = (input: { readonly concurrency?: number }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const stranded = yield* journal.listRuns({ states: ['queued', 'running'], limit: 1000 })
      const results = yield* Effect.forEach(
        stranded,
        row =>
          kernel.invoke(runsResume, { runId: row.run_id }).pipe(
            Effect.map(run => ({ _tag: 'resumed' as const, run })),
            Effect.catch(error =>
              Effect.succeed(
                error._tag === 'PlanDrift'
                  ? { _tag: 'drifted' as const, drift: { runId: row.run_id, added: error.added, removed: error.removed } }
                  : { _tag: 'failed' as const, failure: { runId: row.run_id, error: `${error._tag}: ${error.message}` } },
              ),
            ),
          ),
        { concurrency: input.concurrency ?? 4 },
      )
      const report: RecoveryReport = {
        resumed: results.flatMap(result => (result._tag === 'resumed' ? [result.run] : [])),
        drifted: results.flatMap(result => (result._tag === 'drifted' ? [result.drift] : [])),
        failed: results.flatMap(result => (result._tag === 'failed' ? [result.failure] : [])),
      }
      return report
    }).pipe(Effect.withSpan('runs recover'))

  const start = (input: typeof runsStart.input.Type) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const kinds = yield* kernel.invoke(runsKinds, {})
      if (!kinds.some(entry => entry.kind === input.kind)) {
        const known = kinds.map(entry => entry.kind).sort()
        return yield* new UnknownRunKind({
          kind: input.kind,
          known,
          message: `no plugin registers run kind ${input.kind}; use one of [${known.join(', ')}] or install the plugin that provides it`,
        })
      }
      const runId = input.runId ?? crypto.randomUUID()
      const pin = yield* kernel.pin
      const initial = RunLifecycle.initial(runId)
      const created = yield* journal.createRun({
        runId,
        kind: input.kind,
        threadId: input.threadId ?? null,
        input: input.input,
        snapshot: initial.persisted,
        pin: { identity: pin.identity, plugins: pin.plugins },
      })
      if (!created) return yield* Effect.andThen(pin.release, kick(runId))
      parkedPins.set(runId, pin)
      yield* journal.appendEvent(runId, lifecycleEvent(initial.view)).pipe(Effect.onError(() => releasePin(runId)))
      // `advance` keeps the pin when the run parks and releases it otherwise; a failed or interrupted start releases it here.
      return yield* exclusive(runId, advance(runId, { rePin: false, steal: true })).pipe(Effect.onError(() => releasePin(runId)))
    }).pipe(Effect.withSpan('run start', { attributes: { kind: input.kind } }))

  const get = (runId: string) =>
    Effect.gen(function* () {
      const row = yield* load(runId)
      const activities = yield* journal.activities(runId)
      const detail: RunDetail = {
        ...summary(row),
        input: row.input,
        output: row.output,
        pin: pinOf(row),
        activities: activities.map(entry => ({ name: entry.name, committedAt: entry.committed_at })),
      }
      return detail
    })

  return { drive, exclusive, advance, kick, answer, watch, recover, start, get, load, caller }
}

export interface RunsOptions {
  /** How often `runs.watch` re-reads the journal for events other processes wrote; this process's writes wake it at once. */
  readonly pollInterval?: Duration.Input
  readonly version?: string
}

/** The durable runs engine. Its setup needs a `SqlClient` (see `@maocode/storage-sqlite`) and migrates its own tables. */
export const runsPlugin = (options: RunsOptions = {}) => {
  const parkedPins: ParkedPins = new Map()
  return definePlugin({
    id: 'runs',
    version: options.version ?? '0.2.0',
    operations: [
      runsStart,
      runsResume,
      runsRetry,
      runsPause,
      runsCancel,
      runsApprove,
      runsReject,
      runsGet,
      runsList,
      runsWatch,
      runsKinds,
      runsRecover,
      runsDrive,
      runsBody,
    ],
    setup: Effect.gen(function* () {
      yield* migrate({ plugin: 'runs', migrations })
      const wake = yield* PubSub.sliding<void>(1)
      const journal = yield* makeJournal({ onEvent: Effect.asVoid(PubSub.publish(wake, undefined)) })
      const engine = makeEngine(journal, wake, options.pollInterval ?? '1 second', parkedPins)
      return [
        contribute(runsKinds).impl({ name: 'registry', run: () => Effect.succeed([]) }),
        contribute(runsStart).impl({ name: 'journal', run: engine.start }),
        contribute(runsDrive).impl({ name: 'journal', run: engine.drive }),
        contribute(runsResume).impl({
          name: 'journal',
          run: input => engine.exclusive(input.runId, engine.advance(input.runId, { event: 'resume', rePin: input.rePin ?? false, steal: true })),
        }),
        contribute(runsRetry).impl({
          name: 'journal',
          run: input => engine.exclusive(input.runId, engine.advance(input.runId, { event: 'retry', rePin: input.rePin ?? false, steal: true })),
        }),
        contribute(runsPause).impl({
          name: 'journal',
          run: input =>
            Effect.gen(function* () {
              const row = yield* engine.load(input.runId)
              const state = RunLifecycle.read(row.snapshot).state
              if (state === 'paused') return { recorded: false, run: summary(row) }
              if (state !== 'running') return yield* conflict(input.runId, state, `run ${input.runId} is ${state}; only a running run can be paused`)
              const recorded = yield* journal.recordSignal({
                runId: input.runId,
                signalId: `pause:${crypto.randomUUID()}`,
                kind: 'pause',
                payload: { key: null, by: yield* engine.caller, reason: 'paused' },
              })
              return { recorded, run: summary(row) }
            }),
        }),
        contribute(runsCancel).impl({
          name: 'journal',
          run: input =>
            Effect.gen(function* () {
              const row = yield* engine.load(input.runId)
              if (RunLifecycle.isFinal(RunLifecycle.read(row.snapshot).state)) return { recorded: false, run: summary(row) }
              const recorded = yield* journal.recordSignal({
                runId: input.runId,
                signalId: 'cancel',
                kind: 'cancel',
                payload: { key: null, by: yield* engine.caller, reason: input.reason ?? 'cancelled' },
              })
              return { recorded, run: yield* engine.kick(input.runId) }
            }),
        }),
        contribute(runsApprove).impl({ name: 'journal', run: input => engine.answer({ ...input, kind: 'approve', reason: 'approved' }) }),
        contribute(runsReject).impl({ name: 'journal', run: input => engine.answer({ ...input, kind: 'reject' }) }),
        contribute(runsGet).impl({ name: 'journal', run: input => engine.get(input.runId) }),
        contribute(runsList).impl({
          name: 'journal',
          run: input =>
            Effect.map(journal.listRuns({ limit: input.limit ?? 100, states: input.states, kind: input.kind, threadId: input.threadId }), rows =>
              rows.map(summary),
            ),
        }),
        contribute(runsWatch).impl({ name: 'journal', run: engine.watch }),
        contribute(runsRecover).impl({ name: 'journal', run: engine.recover }),
      ]
    }),
  })
}
