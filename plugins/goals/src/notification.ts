import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { type NotificationKind, NotificationKinds, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

/** The producer identity a stopped goal is published under; the center accepts the kind from this owner only. */
const goalsProducer: Participant = { id: 'goals', kind: 'service' }

const phases = ['paused', 'blocked'] as const

/**
 * A goal that stopped working for its owner: paused by a stall or a budget, or blocked by something the agent could not
 * get past. The payload names the goal, its phase and the reason code, so a later round updates the row it already has.
 * The recovery text stays in the body: it names the command for that exact reason.
 */
export const goalStoppedKind = NotificationKinds.define({
  id: 'goals.stopped',
  title: 'A goal stopped',
  version: 1,
  producer: 'goals',
  severity: 'failed',
  payload: Schema.Struct({
    goalId: Schema.String.check(Schema.isMaxLength(200)),
    phase: Schema.Literals(phases),
    reason: Schema.String.check(Schema.isMaxLength(200)),
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const goalNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: goalStoppedKind, owner: { ...goalsProducer, installation: null } }]

/** One goal is one row: a second stop updates it, and the goal's own revision keeps the occurrences apart. */
export const goalStoppedDedupeKey = (goalId: string): string => `goals.stopped:${goalId}`.slice(0, 400)

/** What one stopped goal says, and the person it works for. */
export interface StoppedGoal {
  /** `goal.owner`: the person the goal works for. */
  readonly participant: string
  readonly goalId: string
  readonly threadId: string
  /** The phase it settled in, and the reason code the goal recorded. */
  readonly phase: (typeof phases)[number]
  readonly reason: string
  /** The goal's revision, bumped by every change: it orders two stops of one goal. */
  readonly revision: number
  readonly title: string
  readonly body: string
}

/**
 * One neutral event, published as the goals producer: a center stores it if one is loaded, and nothing happens when it
 * is not, so goals never depends on the inbox. The goal's own row in `goals.list` stays the record either way.
 */
export const publishStoppedGoal = (goal: StoppedGoal): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const dedupeKey = goalStoppedDedupeKey(goal.goalId)
    return yield* NotificationKinds.publish({
      kind: goalStoppedKind,
      payload: { goalId: goal.goalId, phase: goal.phase, reason: goal.reason },
      audience: { _tag: 'Participant', participant: goal.participant },
      eventId: `${dedupeKey}:${goal.revision}`.slice(0, 200),
      dedupeKey,
      sourceRevision: goal.revision,
      subject: { kind: 'goal', id: goal.goalId.slice(0, 200), thread: goal.threadId },
      title: goal.title.slice(0, 200),
      body: goal.body.slice(0, 2_000),
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(
      withInvocation({
        participant: goalsProducer,
        scope: { thread: goal.threadId },
        correlationId: `goal-notification:${goal.goalId}`.slice(0, 200),
      }),
      Effect.provideService(CallerGrant, undefined),
    )
  })
