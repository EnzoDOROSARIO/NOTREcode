import { contribute, CurrentInvocation, definePlugin, Kernel, KernelHandle, type Pin, type PinRef, withInvocation } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Duration, Effect, Option, PubSub, Schema, Semaphore, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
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
  runsSignal,
  runsStart,
  runsWatch,
  type SignalDelivery,
  UnknownRunKind,
  WaitOutcome,
} from './contracts.ts'
import { type Journal, makeJournal, migrations, type RunRow, type SignalRow } from './journal.ts'
import { type LifecycleView, type MachineEvent, RunLifecycle } from './run-machine.ts'
import { CurrentRunScope, type RunScopeShape } from './run-scope.ts'

/** A decision lives in the journal under its wait key. `{ value }` is the pre-decision envelope, kept so an older run can resume after rePin. */
const StoredApproval = Schema.Union([Schema.Struct({ decision: ApprovalDecision }), Schema.Struct({ value: Schema.String })])
const decodeStoredApproval = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredApproval))
const encodeDecision = Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ decision: ApprovalDecision })))
const decodeWaitOutcome = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ value: WaitOutcome })))
const encodeWaitOutcome = Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ value: WaitOutcome })))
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
    pendingWait: view.pendingWait,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const lifecycleEvent = (view: LifecycleView) => ({
  _tag: 'Lifecycle' as const,
  state: view.state,
  reason: view.reason,
  pendingApproval: view.pendingApproval,
  pendingWait: view.pendingWait,
})

const conflict = (runId: string, state: RunSummary['state'], message: string) => new RunStateConflict({ runId, state, message })

/**
 * Kernel pins of runs started in this process and parked since (waiting for approval, paused). Holding the pin keeps
 * the pinned generation alive, so a hot reload while a run waits does not turn its approval into `PlanDrift`: the run
 * resumes on the plugins it started with. Outlives generations (the runs plugin's own setup runs again on each one).
 */
type ParkedPins = Map<string, Pin>

const isParked = (state: RunSummary['state']) => state === 'waitingApproval' || state === 'waiting' || state === 'paused'

/**
 * One lock per run, per database, per process. Keyed on the `SqlClient` and not on the plugin instance: a config apply
 * resolves the builtins again, so the next generation carries a new `runsPlugin()` whose drivers, recovery and timer
 * fiber must still exclude the previous generation's in-flight driver. A held lock is a live driver in this process.
 */
const driverLocks = new WeakMap<SqlClient.SqlClient, ProcessDrivers>()

/**
 * This process's drivers on one database: the per-run locks and the lease owner id. Every generation shares them, so a
 * reload never makes this process look like another one to its own leases.
 */
interface ProcessDrivers {
  readonly locks: Map<string, Semaphore.Semaphore>
  readonly owner: string
}

const driversOf = (sql: SqlClient.SqlClient) => {
  const existing = driverLocks.get(sql)
  if (existing !== undefined) return existing
  const created: ProcessDrivers = { locks: new Map(), owner: crypto.randomUUID() }
  driverLocks.set(sql, created)
  return created
}

/** What `advance` did: drove the run, or (recovery only) left it to the live driver of another process. */
type Advanced = { readonly _tag: 'Advanced'; readonly run: RunSummary } | { readonly _tag: 'Leased'; readonly owner: string; readonly until: number }

/** Who a wake from the timer fiber is recorded as. */
const timerParticipant = { id: 'runs:timer', kind: 'service' } as const

const makeEngine = (options: {
  readonly journal: Journal
  readonly wake: PubSub.PubSub<void>
  readonly timers: PubSub.PubSub<void>
  readonly pollInterval: Duration.Input
  readonly timerPollInterval: Duration.Input
  readonly parkedPins: ParkedPins
  readonly drivers: ProcessDrivers
  readonly leaseMillis: number
  readonly heartbeatMillis: number
}) => {
  const { journal, wake, pollInterval, timerPollInterval, parkedPins, leaseMillis, heartbeatMillis } = options
  const { locks, owner } = options.drivers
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

    const outcomeOf = (key: string) =>
      Effect.flatMap(
        journal.findActivity(runId, key),
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: stored => Effect.map(Effect.orDie(decodeWaitOutcome(stored)), envelope => Option.some(envelope.value)),
        }),
      )

    const commitOutcome = (key: string, outcome: WaitOutcome) =>
      Effect.gen(function* () {
        const result = yield* Effect.orDie(encodeWaitOutcome({ value: outcome }))
        yield* journal.commitActivity({ runId, epoch, name: key, idempotencyKey: `${runId}/${key}`, result })
      })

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
        const waiting = current.state === 'waiting' ? current.pendingWait : null
        if (signal.kind === 'wake' && waiting !== null && waiting.key === signal.payload.key) {
          if (Option.isNone(yield* outcomeOf(waiting.key))) {
            const at = yield* Clock.currentTimeMillis
            const outcome: WaitOutcome =
              signal.payload.reason === 'event'
                ? { _tag: 'Received', at, by: signal.payload.by, data: signal.payload.data ?? null }
                : waiting.kind === 'event'
                  ? { _tag: 'TimedOut', at }
                  : { _tag: 'Fired', at }
            yield* commitOutcome(waiting.key, outcome)
          }
          yield* transition({ type: 'wake' })
          yield* journal.settleWait(runId, waiting.key)
        }
        if (signal.kind === 'cancel') yield* transition({ type: 'cancel', reason: signal.payload.reason ?? 'cancelled' })
        if (signal.kind === 'pause') yield* transition({ type: 'pause' })
        yield* journal.consumeSignal({ runId, epoch, signalId: signal.signal_id })
      })

    const drain = Effect.flatMap(journal.pendingSignals(runId), signals => Effect.forEach(signals, applySignal, { discard: true }))

    const scope = (): RunScopeShape => {
      let approvals = 0
      let waits = 0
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
        nextWaitKey: Effect.sync(() => `wait:${++waits}`),
        wait: (key, spec) =>
          Effect.gen(function* () {
            const already = yield* outcomeOf(key)
            if (Option.isSome(already)) return already.value
            yield* boundary
            const now = yield* Clock.currentTimeMillis
            // A deadline that already passed (a replay after a long restart, a timer of 0) settles without parking.
            if (spec.until !== null && spec.until <= now) {
              const outcome: WaitOutcome = spec.kind === 'timer' ? { _tag: 'Fired', at: now } : { _tag: 'TimedOut', at: now }
              yield* commitOutcome(key, outcome)
              return outcome
            }
            yield* journal.recordWait({ runId, key, kind: spec.kind, until: spec.until, event: spec.event })
            yield* transition({ type: 'waitRequested', key, kind: spec.kind, until: spec.until, event: spec.event })
            if (spec.until !== null) yield* PubSub.publish(options.timers, undefined)
            // An event delivered before the wait was persisted is applied here instead of being lost.
            yield* drain
            const decided = yield* outcomeOf(key)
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

  const lockOf = (runId: string) => {
    const lock = locks.get(runId) ?? Semaphore.makeUnsafe(1)
    locks.set(runId, lock)
    return lock
  }

  /** One driver per run in this process; across processes the claim epoch fences a superseded driver. */
  const exclusive = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) => Effect.suspend(() => lockOf(runId).withPermit(effect))

  /** `None` when a driver in this process holds the run: it is live, not stranded. */
  const exclusiveIfFree = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) => Effect.suspend(() => lockOf(runId).withPermitsIfAvailable(1)(effect))

  const advanced = (run: RunSummary): Advanced => ({ _tag: 'Advanced', run })

  /** Keeps the claim's lease live while this process drives; stops once a newer claim superseded it. */
  const heartbeat = (runId: string, epoch: number) =>
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.millis(heartbeatMillis))
        if (!(yield* journal.heartbeat({ runId, epoch, leaseMillis }))) return
      }
    }).pipe(Effect.catchCause(cause => Effect.logWarning(`run ${runId} lost its lease heartbeat; another process may recover it`, cause)))

  /**
   * Claims the run, applies `event` and pending signals, then drives it if it is running. `steal: false` leaves a
   * `running` run alone: another driver (here or in another process) owns it and drains signals at its next boundary.
   * `respectLease` (recovery) answers `Leased` while another process's lease on it is live.
   */
  const advanceOrLeased = (
    runId: string,
    request: { readonly event?: 'resume' | 'retry'; readonly rePin: boolean; readonly steal: boolean; readonly respectLease?: boolean },
  ) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const row = yield* load(runId)
      const state = RunLifecycle.read(row.snapshot).state
      if (request.event === 'retry' && state !== 'failed') return yield* conflict(runId, state, `run ${runId} is ${state}; only a failed run can be retried`)
      if (RunLifecycle.isFinal(state) || (!request.steal && state === 'running')) return advanced(summary(row))
      // A run another process drives is not stranded, whatever its plan: checked before drift, then again by the claim.
      if (
        request.respectLease === true &&
        row.owner !== null &&
        row.owner !== owner &&
        row.lease_until !== null &&
        row.lease_until > (yield* Clock.currentTimeMillis)
      )
        return { _tag: 'Leased', owner: row.owner, until: row.lease_until } satisfies Advanced
      // An explicit resume or retry on drifted plugins fails before it changes anything.
      if (request.event !== undefined && !request.rePin) yield* kernel.invoke(runsKinds, {}, { pin: pinOf(row) })
      const claimed = yield* journal.claim({ runId, owner, leaseMillis, respectLease: request.respectLease === true })
      if (Option.isNone(claimed)) return { _tag: 'Leased', owner: row.owner ?? 'unknown', until: row.lease_until ?? 0 } satisfies Advanced
      const epoch = claimed.value
      // Interrupted or done, the drive gives the run up at once; only a crash leaves the lease to lapse.
      yield* Effect.addFinalizer(() => Effect.ignore(journal.releaseLease({ runId, epoch })))
      yield* Effect.forkScoped(heartbeat(runId, epoch))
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
      return advanced(summary(after))
    }).pipe(Effect.scoped)

  /** Every caller but recovery takes the run regardless of leases: an explicit resume supersedes the old driver by epoch. */
  const advance = (runId: string, request: { readonly event?: 'resume' | 'retry'; readonly rePin: boolean; readonly steal: boolean }) =>
    Effect.flatMap(advanceOrLeased(runId, request), result =>
      result._tag === 'Advanced' ? Effect.succeed(result.run) : Effect.die(`run ${runId} was leased although the lease was not respected`),
    )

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

  const watch = (input: { readonly runId?: string; readonly after?: number; readonly fromNow?: boolean }) =>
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
        const start = input.after ?? (input.fromNow === true ? yield* journal.latestSeq : 0)
        return Stream.paginate(start, page)
      }),
    )

  /**
   * Resumes `listed` only if nothing touched it since it was listed: no driver in this process holds it, and its claim
   * epoch and state are unchanged (a run started or driven here since then is live, not stranded).
   */
  const resumeStranded = (listed: RunRow) =>
    Effect.map(
      exclusiveIfFree(
        listed.run_id,
        Effect.gen(function* () {
          const row = yield* load(listed.run_id)
          const state = RunLifecycle.read(row.snapshot).state
          if (row.epoch !== listed.epoch || (state !== 'queued' && state !== 'running')) return Option.none<Advanced>()
          return Option.some(yield* advanceOrLeased(listed.run_id, { event: 'resume', rePin: false, steal: true, respectLease: true }))
        }),
      ),
      Option.flatten,
    )

  const recover = (input: { readonly concurrency?: number }) =>
    Effect.gen(function* () {
      const stranded = yield* journal.listRuns({ states: ['queued', 'running'], limit: 1000 })
      const results = yield* Effect.forEach(
        stranded,
        row =>
          resumeStranded(row).pipe(
            Effect.map(
              Option.match({
                onNone: () => ({ _tag: 'live' as const }),
                onSome: (result: Advanced) =>
                  result._tag === 'Advanced'
                    ? { _tag: 'resumed' as const, run: result.run }
                    : { _tag: 'leased' as const, lease: { runId: row.run_id, owner: result.owner, until: result.until } },
              }),
            ),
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
        leased: results.flatMap(result => (result._tag === 'leased' ? [result.lease] : [])),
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
      // Created under the run's lock, so recovery never sees it `queued` and unheld.
      const started = yield* exclusive(
        runId,
        Effect.gen(function* () {
          const created = yield* journal.createRun({
            runId,
            kind: input.kind,
            threadId: input.threadId ?? null,
            input: input.input,
            snapshot: initial.persisted,
            pin: { identity: pin.identity, plugins: pin.plugins },
          })
          if (!created) return Option.none<RunSummary>()
          parkedPins.set(runId, pin)
          yield* journal.appendEvent(runId, lifecycleEvent(initial.view))
          // `advance` keeps the pin when the run parks and releases it otherwise; a failed or interrupted start releases it here.
          return Option.some(yield* advance(runId, { rePin: false, steal: true }))
        }).pipe(Effect.onError(() => releasePin(runId))),
      )
      if (Option.isSome(started)) return started.value
      return yield* Effect.andThen(pin.release, kick(runId))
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

  /** One `wake` signal per wait: the first of the deadline and the event wins, a redelivery records nothing. */
  const wakeWait = (
    wait: { readonly runId: string; readonly key: string },
    payload: { readonly by: string; readonly reason: 'timer' | 'event'; readonly data?: typeof Schema.Json.Type },
  ) =>
    Effect.gen(function* () {
      const recorded = yield* journal.recordSignal({
        runId: wait.runId,
        signalId: `wake:${wait.key}`,
        kind: 'wake',
        payload:
          payload.data === undefined
            ? { key: wait.key, by: payload.by, reason: payload.reason }
            : { key: wait.key, by: payload.by, reason: payload.reason, data: payload.data },
      })
      const run = yield* kick(wait.runId)
      const delivery: SignalDelivery = { runId: wait.runId, key: wait.key, recorded, state: run.state }
      return delivery
    })

  const signal = (input: typeof runsSignal.input.Type) =>
    Effect.gen(function* () {
      const by = yield* caller
      const waits = yield* journal.waitingFor({ event: input.event, runId: input.runId })
      const delivered = yield* Effect.forEach(waits, wait =>
        wakeWait({ runId: wait.run_id, key: wait.key }, input.data === undefined ? { by, reason: 'event' } : { by, reason: 'event', data: input.data }),
      )
      return { delivered }
    }).pipe(Effect.withSpan('runs signal', { attributes: { event: input.event } }))

  /**
   * The timer fiber: fires every due wait, then sleeps until the next deadline (or `timerPollInterval`, to see waits
   * another process parked). A new wait in this process wakes it at once. Driven by `Clock`, so tests move time with
   * `TestClock`; the poll interval only bounds how late another process's wait can fire here.
   */
  const timerLoop = Effect.gen(function* () {
    const subscription = yield* PubSub.subscribe(options.timers)
    const ceiling = Duration.toMillis(Duration.fromInputUnsafe(timerPollInterval))
    while (true) {
      const now = yield* Clock.currentTimeMillis
      const next = yield* journal.nextDue
      // One read per tick: the earliest open deadline decides whether anything is due, when to sleep, and nothing else.
      const overdue = Option.match(next, { onNone: () => false, onSome: at => at <= now })
      const due = overdue ? yield* journal.dueWaits({ now, limit: 100 }) : []
      yield* Effect.forEach(
        due,
        wait =>
          wakeWait({ runId: wait.run_id, key: wait.key }, { by: timerParticipant.id, reason: 'timer' }).pipe(
            Effect.withSpan('run timer fire', { attributes: { runId: wait.run_id, key: wait.key } }),
            Effect.catchCause(cause => Effect.logWarning(`timer wait ${wait.key} of run ${wait.run_id} failed to wake it; inspect it with runs.get`, cause)),
          ),
        { concurrency: 8, discard: true },
      )
      if (due.length === 100) continue
      // Firing settles waits, so the earliest open deadline moved: re-read it (or keep the fresh one) and sleep until it.
      const after = overdue ? yield* journal.nextDue : next
      const delay = Option.match(after, { onNone: () => ceiling, onSome: at => Math.max(0, Math.min(ceiling, at - now)) })
      yield* Effect.raceFirst(PubSub.take(subscription), Effect.sleep(Duration.millis(delay)))
    }
  }).pipe(Effect.scoped, withInvocation({ participant: timerParticipant, scope: {}, correlationId: 'runs:timer' }))

  return { drive, exclusive, advance, kick, answer, watch, recover, start, get, load, caller, signal, timerLoop }
}

export interface RunsOptions {
  /** How often `runs.watch` re-reads the journal for events other processes wrote; this process's writes wake it at once. */
  readonly pollInterval?: Duration.Input
  /**
   * How often the timer fiber re-reads the journal for waits another process parked (a wait parked here wakes it at
   * once, and a known deadline is slept until exactly). Longer than `pollInterval` on purpose: a late cross-process
   * timer only delays a wake, while the poll cost is paid on every idle tick.
   */
  readonly timerPollInterval?: Duration.Input
  /**
   * How long a claim stays this process's without a heartbeat (milliseconds, default 15 000). Recovery in another
   * process skips a run whose lease is live and takes it once it lapsed, so after a crash a run waits at most this long.
   */
  readonly lease?: number
  /** How often a driving process extends its lease (milliseconds, default 5000). Keep it well under `lease`. */
  readonly heartbeat?: number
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
      runsSignal,
      runsDrive,
      runsBody,
    ],
    setup: Effect.gen(function* () {
      yield* migrate({ plugin: 'runs', migrations })
      const wake = yield* PubSub.sliding<void>(1)
      const journal = yield* makeJournal({ onEvent: Effect.asVoid(PubSub.publish(wake, undefined)) })
      const timers = yield* PubSub.sliding<void>(1)
      const drivers = driversOf(yield* SqlClient.SqlClient)
      const engine = makeEngine({
        journal,
        wake,
        timers,
        pollInterval: options.pollInterval ?? '1 second',
        timerPollInterval: options.timerPollInterval ?? '30 seconds',
        parkedPins,
        drivers,
        leaseMillis: options.lease ?? 15_000,
        heartbeatMillis: options.heartbeat ?? 5_000,
      })
      // The timer fiber lives as long as this generation; it reaches the kernel once it is live.
      const handle = yield* KernelHandle
      yield* Effect.forkScoped(
        Effect.flatMap(handle.ready, kernel => Effect.provideService(engine.timerLoop, Kernel, kernel)).pipe(
          Effect.catchCause(cause => Effect.logWarning('the runs timer fiber stopped; durable timers fire again after a restart', cause)),
        ),
      )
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
        contribute(runsSignal).impl({ name: 'journal', run: engine.signal }),
      ]
    }),
  })
}
