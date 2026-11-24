import { Context, Effect, Option, Schema } from 'effect'
import { type ApprovalDecision, ApprovalMode } from './approval.ts'
import type { JournalError, StaleEpoch, WaitOutcome } from './contracts.ts'
import { describe, isRunControl, type RunControl } from './run-control.ts'

/** The driver's side of a run body: journal access fenced on the drive's claim. Built by the runs plugin per drive. */
export interface RunScopeShape {
  readonly runId: string
  readonly lookup: (name: string) => Effect.Effect<Option.Option<string>, JournalError>
  /** Applies pending signals; fails with `RunSuspended` once the run is no longer running (paused, cancelled). */
  readonly boundary: Effect.Effect<void, RunControl>
  readonly started: (name: string, idempotencyKey: string) => Effect.Effect<void, JournalError>
  readonly failed: (name: string, idempotencyKey: string, error: string) => Effect.Effect<void, JournalError>
  readonly commit: (name: string, idempotencyKey: string, result: string) => Effect.Effect<void, JournalError | StaleEpoch>
  readonly nextApprovalKey: Effect.Effect<string>
  /**
   * Persists the wait, applies signals that already arrived, and returns the journaled decision. A rejection only
   * resumes the body when it waits with `onReject: 'return'`; otherwise it fails the run and this suspends.
   */
  readonly approval: (key: string, reason: string, onReject: ApprovalMode) => Effect.Effect<ApprovalDecision, RunControl>
  readonly nextWaitKey: Effect.Effect<string>
  /**
   * Persists a timer or event wait and suspends (`waiting`); returns the journaled outcome once the deadline passed or
   * `runs.signal` delivered the event. A deadline already in the past returns without parking.
   */
  readonly wait: (
    key: string,
    spec: { readonly kind: 'timer' | 'event'; readonly until: number | null; readonly event: string | null },
  ) => Effect.Effect<WaitOutcome, RunControl>
}

export class RunScope extends Context.Service<RunScope, RunScopeShape>()('maocode/runs/RunScope') {}

/** Set by `runs.drive` around its `runs.body` call; the body's `impl` reads it, since kernel calls carry no services. */
export const CurrentRunScope = Context.Reference<RunScopeShape | undefined>('maocode/runs/CurrentRunScope', { defaultValue: () => undefined })

const Envelope = Schema.fromJsonString(Schema.Struct({ value: Schema.optionalKey(Schema.Unknown) }))
const decodeEnvelope = Schema.decodeUnknownEffect(Envelope)
const encodeEnvelope = Schema.encodeEffect(Envelope)

export interface ActivityOptions<A> {
  /** Codec of the result: the journal stores it as JSON and a replay decodes it instead of running the effect. */
  readonly output: Schema.Codec<A, unknown>
  /** Key the side effect deduplicates itself with, so a crash between the effect and its commit cannot repeat it. Defaults to `<runId>/<name>`. */
  readonly idempotencyKey?: string
}

/** The effect, or a function of the idempotency key for effects that need it (tool calls, payments, appends). */
export type ActivityEffect<A, E, R> = Effect.Effect<A, E, R> | ((context: { readonly idempotencyKey: string }) => Effect.Effect<A, E, R>)

/**
 * A journaled step of a run body. `name` is unique within the run. On replay a committed activity returns its
 * journaled result without running; otherwise pending signals apply first (cancel and pause take effect here), then the
 * effect runs and its result is committed. A crash between the effect and its commit runs it again with the same
 * idempotency key: the effect must reconcile on it.
 */
export const activity = <A, E, R>(name: string, effect: ActivityEffect<A, E, R>, options: ActivityOptions<A>): Effect.Effect<A, E | RunControl, R | RunScope> =>
  Effect.gen(function* () {
    const scope = yield* RunScope
    const idempotencyKey = options.idempotencyKey ?? `${scope.runId}/${name}`
    const codec = Schema.toCodecJson(options.output)
    const committed = yield* scope.lookup(name)
    if (Option.isSome(committed)) {
      const envelope = yield* Effect.orDie(decodeEnvelope(committed.value))
      return yield* Effect.orDie(Schema.decodeUnknownEffect(codec)(envelope.value))
    }
    yield* scope.boundary
    yield* scope.started(name, idempotencyKey)
    const result = yield* (Effect.isEffect(effect) ? effect : effect({ idempotencyKey })).pipe(
      Effect.tapError(error => (isRunControl(error) ? Effect.void : scope.failed(name, idempotencyKey, describe(error)))),
    )
    const encoded = yield* Effect.orDie(Effect.flatMap(Schema.encodeUnknownEffect(codec)(result), value => encodeEnvelope({ value })))
    yield* scope.commit(name, idempotencyKey, encoded)
    return result
  }).pipe(Effect.withSpan('run activity', { attributes: { name } }))

/**
 * Waits for a human approval inside a run body. The wait is persisted (`waitingApproval`) and the run suspends; a
 * `runs.approve` from any process resumes it and this returns the approver. `key` names the wait across replays; it
 * defaults to the position of the call in the body, which is stable as long as the body is deterministic.
 *
 * `onReject` decides what a rejection does. The default (`'fail'`) fails the run, and `runs.retry` asks again. With
 * `'return'` the rejection is journaled and the call returns `{ _tag: 'Rejected', by, reason? }` instead, so the body
 * can tell a model or an operator and keep going; a replay returns the same decision without asking again.
 */
export interface AwaitApprovalOptions {
  readonly key?: string
  readonly onReject?: ApprovalMode
}

export function awaitApproval(
  reason: string,
  options?: AwaitApprovalOptions & { readonly onReject?: 'fail' },
): Effect.Effect<{ readonly by: string }, RunControl, RunScope>
export function awaitApproval(
  reason: string,
  options: AwaitApprovalOptions & { readonly onReject: 'return' },
): Effect.Effect<ApprovalDecision, RunControl, RunScope>
export function awaitApproval(
  reason: string,
  options: AwaitApprovalOptions = {},
): Effect.Effect<ApprovalDecision | { readonly by: string }, RunControl, RunScope> {
  return Effect.gen(function* () {
    const scope = yield* RunScope
    const key = options.key === undefined ? yield* scope.nextApprovalKey : `approval:${options.key}`
    const onReject = options.onReject ?? 'fail'
    const decision = yield* scope.approval(key, reason, onReject)
    if (onReject === 'return') return decision
    return decision._tag === 'Approved' ? { by: decision.by } : decision
  })
}
