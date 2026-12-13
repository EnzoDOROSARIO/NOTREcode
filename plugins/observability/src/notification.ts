import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { type NotificationKind, NotificationKinds, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

/** The producer identity a health finding is published under; the center accepts the kind from this owner only. */
const observabilityProducer: Participant = { id: 'observability', kind: 'service' }

/**
 * One background failure that reached its notification threshold. The payload names which health entry, how long its
 * streak is and whether the check measures a condition, so a later report updates the row instead of stacking another.
 * Never the recorded error: the readable text is the notification's own title and body.
 */
const healthFindingKind = NotificationKinds.define({
  id: 'health.finding',
  title: 'A health check fails',
  version: 1,
  producer: 'observability',
  severity: 'failed',
  payload: Schema.Struct({
    key: Schema.String.check(Schema.isMaxLength(400)),
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    windowed: Schema.Boolean,
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const healthNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: healthFindingKind, owner: { ...observabilityProducer, installation: null } }]

/** One entry is one row: a longer streak updates that row, and a recovery starts a new occurrence under the same key. */
const healthFindingDedupeKey = (key: string): string => `health.finding:${key}`.slice(0, 400)

/** What one health finding says, and the person it belongs to. */
export interface HealthFinding {
  /** The id of the participant the entry belongs to: the runtime's own participant. */
  readonly participant: string
  /** `source|problem`, the health entry's key. */
  readonly key: string
  /** The streak length when the threshold was crossed; it only grows, so it orders two reports of one entry. */
  readonly count: number
  /** A windowed check reports a measured condition instead of a streak of failures. */
  readonly windowed: boolean
  readonly title: string
  readonly body: string
}

/**
 * One neutral event, published as the observability producer: a center stores it if one is loaded, and nothing happens
 * when it is not, so health never depends on the inbox. `health.list` stays the record either way.
 */
export const publishHealthFinding = (finding: HealthFinding): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const dedupeKey = healthFindingDedupeKey(finding.key)
    return yield* NotificationKinds.publish({
      kind: healthFindingKind,
      payload: { key: finding.key, count: finding.count, windowed: finding.windowed },
      audience: { _tag: 'Participant', participant: finding.participant },
      eventId: `${dedupeKey}:${finding.count}`.slice(0, 200),
      dedupeKey,
      sourceRevision: finding.count,
      subject: { kind: 'health', id: finding.key.slice(0, 200) },
      title: finding.title.slice(0, 200),
      body: finding.body.slice(0, 2_000),
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(
      withInvocation({
        participant: observabilityProducer,
        scope: {},
        correlationId: `health-notification:${finding.key}`.slice(0, 200),
      }),
      Effect.provideService(CallerGrant, undefined),
    )
  })
