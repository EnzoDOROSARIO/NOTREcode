import { Deferred, Effect } from 'effect'
import type { AgentEvent, SteerMode } from './contracts.ts'

interface PendingSteer {
  readonly messageId: string
  readonly seq: number
  readonly mode: SteerMode
  delivered: boolean
}

interface ThreadSteering {
  readonly pending: Array<PendingSteer>
  /** The last step a turn on this thread started, so a `queued` event names where the turn was. */
  step: number
  /** The cut of what is in flight (a model call or an interruptible tool) and the prompt it was built from. */
  cut: { readonly through: number; readonly deferred: Deferred.Deferred<void> } | undefined
}

/**
 * Steering delivery for the turns of this process, by thread: `agent.steer` queues a message, the turn reports when a
 * prompt includes it (`delivered`) and when that model call answered (`applied`), and a `now` steer cuts whatever the
 * turn has in flight. Only live progress: the message itself is durable in the thread, so a resumed turn still reads it.
 */
export const makeSteering = (publish: (event: AgentEvent) => Effect.Effect<void>) => {
  const threads = new Map<string, ThreadSteering>()
  const of = (threadId: string) => {
    const existing = threads.get(threadId)
    if (existing !== undefined) return existing
    const created: ThreadSteering = { pending: [], step: 0, cut: undefined }
    threads.set(threadId, created)
    return created
  }
  const nowAfter = (steering: ThreadSteering, through: number) => steering.pending.some(steer => steer.mode === 'now' && steer.seq > through)

  const event = (input: {
    readonly runId: string
    readonly threadId: string
    readonly step: number
    readonly steer: PendingSteer
    readonly state: 'queued' | 'delivered' | 'applied'
  }): AgentEvent => ({
    _tag: 'SteerDelivery',
    runId: input.runId,
    threadId: input.threadId,
    step: input.step,
    messageId: input.steer.messageId,
    messageSeq: input.steer.seq,
    mode: input.steer.mode,
    state: input.state,
  })

  return {
    /** A steering message was posted to the thread: report it queued, and cut what is in flight for a `now` one. */
    queue: (input: { readonly runId: string; readonly threadId: string; readonly messageId: string; readonly seq: number; readonly mode: SteerMode }) =>
      Effect.gen(function* () {
        const steering = of(input.threadId)
        const steer: PendingSteer = { messageId: input.messageId, seq: input.seq, mode: input.mode, delivered: false }
        steering.pending.push(steer)
        yield* publish(event({ runId: input.runId, threadId: input.threadId, step: steering.step, steer, state: 'queued' }))
        // Only what was built before the message existed: a prompt that already holds it needs no restart.
        if (input.mode === 'now' && steering.cut !== undefined && steering.cut.through < input.seq) yield* Deferred.succeed(steering.cut.deferred, undefined)
      }),

    /**
     * Before a model call or an interruptible tool: a cut a `now` steer completes. It is already complete when such a
     * steer arrived after the prompt the work was built from.
     */
    arm: (input: { readonly threadId: string; readonly step: number; readonly through: number }) =>
      Effect.gen(function* () {
        const steering = of(input.threadId)
        steering.step = input.step
        const deferred = yield* Deferred.make<void>()
        steering.cut = { through: input.through, deferred }
        if (nowAfter(steering, input.through)) yield* Deferred.succeed(deferred, undefined)
        return deferred
      }),

    disarm: (threadId: string) =>
      Effect.sync(() => {
        const steering = threads.get(threadId)
        if (steering !== undefined) steering.cut = undefined
      }),

    /** True when a `now` steer arrived after the prompt this step was built from: the step's remaining tools are skipped. */
    nowPending: (input: { readonly threadId: string; readonly through: number }) =>
      Effect.sync(() => {
        const steering = threads.get(input.threadId)
        return steering !== undefined && nowAfter(steering, input.through)
      }),

    /** A model call's prompt includes everything up to `through`. */
    delivered: (input: { readonly runId: string; readonly threadId: string; readonly step: number; readonly through: number }) =>
      Effect.gen(function* () {
        const steering = threads.get(input.threadId)
        if (steering === undefined) return
        for (const steer of steering.pending) {
          if (steer.delivered || steer.seq > input.through) continue
          steer.delivered = true
          yield* publish(event({ ...input, steer, state: 'delivered' }))
        }
      }),

    /** The model call that carried them answered without being cut. */
    applied: (input: { readonly runId: string; readonly threadId: string; readonly step: number }) =>
      Effect.gen(function* () {
        const steering = threads.get(input.threadId)
        if (steering === undefined) return
        const done = steering.pending.filter(steer => steer.delivered)
        steering.pending.splice(0, steering.pending.length, ...steering.pending.filter(steer => !steer.delivered))
        for (const steer of done) yield* publish(event({ ...input, steer, state: 'applied' }))
        if (steering.pending.length === 0 && steering.cut === undefined) threads.delete(input.threadId)
      }),
  }
}

export type Steering = ReturnType<typeof makeSteering>
