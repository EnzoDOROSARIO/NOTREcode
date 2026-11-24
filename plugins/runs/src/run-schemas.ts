import { Schema } from 'effect'
import { ApprovalMode } from './approval.ts'

/**
 * The run lifecycle's data, without the XState machine: `contracts.ts` (and every browser bundle that imports it) needs
 * the Schemas, only the runs plugin needs the machine.
 */
export const runStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused', 'completed', 'failed', 'cancelled'] as const
export const RunState = Schema.Literals(runStates)
export type RunState = typeof RunState.Type

/** `onReject: 'return'` marks a wait whose rejection resumes the body instead of failing the run; absent means fail. */
export const PendingApproval = Schema.Struct({ key: Schema.String, reason: Schema.String, onReject: Schema.optionalKey(ApprovalMode) })
export type PendingApproval = typeof PendingApproval.Type

/**
 * A durable wait that is not a human decision: a timer (`until`, epoch millis), a named event (`event`, delivered by
 * `runs.signal`), optionally bounded by `until` as a timeout, or a child run (`event` is `run.child:<childRunId>`; the
 * engine wakes the parent when the child settles). Nothing in memory has to survive for it to fire.
 */
export const PendingWait = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literals(['timer', 'event', 'child']),
  until: Schema.NullOr(Schema.Number),
  event: Schema.NullOr(Schema.String),
})
export type PendingWait = typeof PendingWait.Type

/**
 * Where a run's saga compensation stands: `pending` (decided, not started), `running`, `done` (every committed
 * compensable activity was undone, newest first) or `failed` (a compensation failed; `runs.compensate` continues).
 */
export const CompensationState = Schema.Literals(['pending', 'running', 'done', 'failed'])
export type CompensationState = typeof CompensationState.Type

/** The machine's `id` and `version`; `runs.drive` names them, so a machine change is plan drift. */
export const runMachineId = 'durable-run'
export const runMachineVersion = '4'
