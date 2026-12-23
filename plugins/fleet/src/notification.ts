import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { NotificationKinds, type ProducedNotificationKind } from '@notrecode/runtime-contracts/notifications'
import { Effect, Schema } from 'effect'

/** The producer identity an away notice is published under; the center accepts the kind from this owner only. */
const fleetProducer: Participant = { id: 'fleet', kind: 'service' }

/** A host that was connected has been away longer than `fleet.awayNoticeMs`: once per absence, resolved when it returns. */
export const hostAwayKind = NotificationKinds.define({
  id: 'fleet.hostAway',
  title: 'A fleet machine went away',
  version: 1,
  payload: Schema.Struct({ host: Schema.String, lastSeenAt: Schema.Number }),
  severity: 'failed',
  producer: 'fleet',
})

/** The kind the center accepts from this producer, declared on the `fleet` entry. */
export const fleetNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [{ kind: hostAwayKind, owner: { ...fleetProducer, installation: null } }]

/** Runs a publish or a resolve as the fleet producer with no caller grant: a notice is never published as the person whose call raised it. */
export const asFleetProducer = <A, E, R>(effect: Effect.Effect<A, E, R>, host: string) =>
  effect.pipe(
    withInvocation({ participant: fleetProducer, scope: {}, correlationId: `fleet.hostAway:${host}`.slice(0, 200) }),
    Effect.provideService(CallerGrant, undefined),
  )
