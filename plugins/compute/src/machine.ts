import { Schema } from 'effect'
import { createActor, setup, type Snapshot } from 'xstate'
import { restoreActor } from 'xstate/persist'
import { MachineState } from './contracts.ts'

const LifecycleContext = Schema.Struct({
  machineId: Schema.String,
  /** The adapter's handle once the machine exists; `destroy` gets it back. */
  handle: Schema.NullOr(Schema.String),
  workerId: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
})

const noPayload = Schema.toStandardSchemaV1(Schema.Struct({}))
const withReason = Schema.toStandardSchemaV1(Schema.Struct({ reason: Schema.String }))

/**
 * A provisioned machine's lifecycle only: Effect (the provisioning run, the adapters) owns the side effects, the machine
 * owns which transitions are legal. Replaying a step after a crash is harmless: an event the current state does not
 * accept is rejected, so `booted` after `joined` changes nothing.
 *
 * requested → booting → enrolling → ready → draining → released, and failed from any live state. `drain` is accepted
 * before ready too: releasing a machine that is still provisioning cleans it up. `destroyFailed` records a teardown the
 * provider did not confirm: it only rewrites the reason, so the machine stays draining and `destroyed` can still arrive.
 * A ready machine whose health probe misses stops taking new work (`unhealthy`) and returns to ready (`healthy`) once the
 * probe answers again.
 */
const computeMachine = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(LifecycleContext),
    input: Schema.toStandardSchemaV1(Schema.Struct({ machineId: Schema.String })),
    events: {
      boot: noPayload,
      booted: Schema.toStandardSchemaV1(Schema.Struct({ handle: Schema.String })),
      joined: Schema.toStandardSchemaV1(Schema.Struct({ workerId: Schema.String })),
      drain: withReason,
      destroyFailed: withReason,
      destroyed: noPayload,
      fail: withReason,
      unhealthy: withReason,
      healthy: noPayload,
    },
  },
}).createMachine({
  id: 'compute-machine',
  version: '1',
  context: ({ input }) => ({ machineId: input.machineId, handle: null, workerId: null, reason: null }),
  initial: 'requested',
  states: {
    requested: {
      on: {
        boot: { target: 'booting' },
        drain: ({ context, event }) => ({ target: 'draining', context: { ...context, reason: event.reason } }),
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    booting: {
      on: {
        booted: ({ context, event }) => ({ target: 'enrolling', context: { ...context, handle: event.handle } }),
        drain: ({ context, event }) => ({ target: 'draining', context: { ...context, reason: event.reason } }),
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    enrolling: {
      on: {
        joined: ({ context, event }) => ({ target: 'ready', context: { ...context, workerId: event.workerId } }),
        drain: ({ context, event }) => ({ target: 'draining', context: { ...context, reason: event.reason } }),
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    ready: {
      on: {
        unhealthy: ({ context, event }) => ({ target: 'unhealthy', context: { ...context, reason: event.reason } }),
        drain: ({ context, event }) => ({ target: 'draining', context: { ...context, reason: event.reason } }),
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    unhealthy: {
      on: {
        healthy: ({ context }) => ({ target: 'ready', context: { ...context, reason: null } }),
        drain: ({ context, event }) => ({ target: 'draining', context: { ...context, reason: event.reason } }),
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    draining: {
      on: {
        // A teardown the provider refused: the machine may still exist, so only the reason changes.
        destroyFailed: ({ context, event }) => ({ context: { ...context, reason: event.reason } }),
        destroyed: { target: 'released' },
        fail: ({ context, event }) => ({ target: 'failed', context: { ...context, reason: event.reason } }),
      },
    },
    released: { type: 'final' },
    failed: { type: 'final' },
  },
})

export type LifecycleEvent = Parameters<ReturnType<typeof createActor<typeof computeMachine>>['send']>[0]

const PersistedView = Schema.Struct({ value: MachineState, context: LifecycleContext })
const decodeView = Schema.decodeUnknownSync(PersistedView)

/**
 * A snapshot as the store keeps it: `restoreActor` validates the rest of the shape itself and reports a snapshot it
 * cannot restore as an error snapshot, so only the fields this file reads are checked here.
 */
const PersistedSnapshot = Schema.declare(
  (input: unknown): input is Snapshot<unknown> => typeof input === 'object' && input !== null && 'status' in input && 'value' in input && 'context' in input,
)
const decodeSnapshot = Schema.decodeUnknownSync(Schema.fromJsonString(PersistedSnapshot))

export interface LifecycleView {
  readonly state: MachineState
  readonly handle: string | null
  readonly workerId: string | null
  readonly reason: string | null
}

const view = (persisted: Snapshot<unknown>): LifecycleView => {
  const decoded = decodeView(persisted)
  return { state: decoded.value, handle: decoded.context.handle, workerId: decoded.context.workerId, reason: decoded.context.reason }
}

export interface LifecycleStep {
  readonly persisted: string
  readonly view: LifecycleView
  /** False when the current state rejected the event (a replayed step after a crash). */
  readonly accepted: boolean
}

/** Persisted machine lifecycle: every step restores the actor from JSON, sends one event, persists and stops. */
export const MachineLifecycle = {
  initial: (machineId: string): LifecycleStep => {
    const actor = createActor(computeMachine, { input: { machineId } }).start()
    const persisted = actor.getPersistedSnapshot()
    actor.stop()
    return { persisted: JSON.stringify(persisted), view: view(persisted), accepted: true }
  },
  apply: (stored: string, event: LifecycleEvent): LifecycleStep => {
    const actor = restoreActor(computeMachine, decodeSnapshot(stored)).start()
    const before = actor.getSnapshot()
    actor.send(event)
    const after = actor.getSnapshot()
    const persisted = actor.getPersistedSnapshot()
    actor.stop()
    return { persisted: JSON.stringify(persisted), view: view(persisted), accepted: after !== before }
  },
  isFinal: (state: MachineState) => state === 'released' || state === 'failed',
}
