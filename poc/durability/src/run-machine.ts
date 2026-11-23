import { Schema } from 'effect'
import { createActor, setup, type Snapshot } from 'xstate'
import { restoreActor } from 'xstate/persist'

const RunContext = Schema.Struct({
  runId: Schema.String,
  pendingApproval: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
})

const noPayload = Schema.toStandardSchemaV1(Schema.Struct({}))
const withReason = Schema.toStandardSchemaV1(Schema.Struct({ reason: Schema.String }))

export const runStates = ['queued', 'running', 'waitingApproval', 'completed', 'failed', 'cancelled'] as const
export type RunState = (typeof runStates)[number]
export const RunState = Schema.Literals(runStates)

/**
 * The run lifecycle only. Effect owns activities and their side effects; the machine owns which
 * transitions are legal, so a `cancel` after `completed` or an `approve` while running is rejected.
 */
export const runMachine = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(RunContext),
    input: Schema.toStandardSchemaV1(Schema.Struct({ runId: Schema.String })),
    events: {
      start: noPayload,
      approvalRequested: Schema.toStandardSchemaV1(Schema.Struct({ activityKey: Schema.String })),
      approve: noPayload,
      reject: withReason,
      finish: noPayload,
      fail: withReason,
      cancel: withReason,
    },
  },
}).createMachine({
  id: 'durable-run',
  version: '1',
  context: ({ input }) => ({ runId: input.runId, pendingApproval: null, reason: null }),
  initial: 'queued',
  states: {
    queued: {
      on: {
        start: { target: 'running' },
        cancel: ({ context, event }) => ({ target: 'cancelled', context: { ...context, reason: event.reason } }),
      },
    },
    running: {
      on: {
        approvalRequested: ({ context, event }) => ({ target: 'waitingApproval', context: { ...context, pendingApproval: event.activityKey } }),
        finish: { target: 'completed' },
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
        cancel: ({ context, event }) => ({ target: 'cancelled', context: { ...context, reason: event.reason } }),
      },
    },
    waitingApproval: {
      on: {
        approve: ({ context }) => ({ target: 'running', context: { ...context, pendingApproval: null } }),
        reject: ({ context, event }) => ({ target: 'failed', context: { ...context, pendingApproval: null, reason: event.reason } }),
        cancel: ({ context, event }) => ({ target: 'cancelled', context: { ...context, pendingApproval: null, reason: event.reason } }),
      },
    },
    completed: { type: 'final' },
    failed: { type: 'final' },
    cancelled: { type: 'final' },
  },
})

export type RunEvent = Parameters<ReturnType<typeof createActor<typeof runMachine>>['send']>[0]

export interface RunView {
  readonly state: RunState
  readonly pendingApproval: string | null
  readonly reason: string | null
}

const PersistedView = Schema.Struct({ value: RunState, context: RunContext })
const decodeView = Schema.decodeUnknownSync(PersistedView)

const view = (persisted: Snapshot<unknown>): RunView => {
  const decoded = decodeView(persisted)
  return { state: decoded.value, pendingApproval: decoded.context.pendingApproval, reason: decoded.context.reason }
}

export interface MachineStep {
  readonly persisted: string
  readonly view: RunView
  /** False when the machine rejected the event in the current state. */
  readonly accepted: boolean
}

const initial = (runId: string): MachineStep => {
  const actor = createActor(runMachine, { input: { runId } }).start()
  const persisted = actor.getPersistedSnapshot()
  actor.stop()
  return { persisted: JSON.stringify(persisted), view: view(persisted), accepted: true }
}

/** Load, apply one event, persist, stop: the actor lives for one transition and its state lives in the journal. */
const apply = (stored: string, event: RunEvent): MachineStep => {
  const actor = restoreActor(runMachine, JSON.parse(stored)).start()
  const before = actor.getSnapshot()
  actor.send(event)
  const after = actor.getSnapshot()
  const persisted = actor.getPersistedSnapshot()
  actor.stop()
  return { persisted: JSON.stringify(persisted), view: view(persisted), accepted: after !== before }
}

/** Persisted run lifecycle: every call restores the actor from JSON and persists it again. */
export class RunLifecycle {
  static readonly initial = initial
  static readonly apply = apply
  static readonly read = (stored: string): RunView => view(JSON.parse(stored))
}
