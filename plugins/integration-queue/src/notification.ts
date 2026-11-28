import { CallerGrant, type Kernel, type Participant, withInvocation } from '@maocode/kernel'
import { type NotificationKind, NotificationKinds, type PublishReceipt } from '@maocode/runtime-contracts/notifications'
import type { ParticipantRef } from '@maocode/threads/contracts'
import { Clock, Effect, Schema } from 'effect'

/** The producer identity a parked integration is published under; the center accepts the kind from this owner only. */
const integrationQueueProducer: Participant = { id: 'integration-queue', kind: 'service' }

/** The statuses that park an entry and tell the person who asked; a landed or cancelled one needs no notice. */
export const parkedStatuses = ['conflicted', 'refused', 'failed'] as const
export type ParkedStatus = (typeof parkedStatuses)[number]

/**
 * An integration parked instead of landing. The payload names the entry and its status only: the recovery text stays the
 * thread message's, so a notification never repeats a failing check's output into someone's inbox.
 */
export const queueParkedKind = NotificationKinds.define({
  id: 'queue.parked',
  version: 1,
  producer: 'integration-queue',
  severity: 'failed',
  payload: Schema.Struct({
    entryId: Schema.String.check(Schema.isMaxLength(200)),
    status: Schema.Literals(parkedStatuses),
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const queueNotificationKinds: ReadonlyArray<{ readonly kind: NotificationKind<unknown>; readonly owner: ParticipantRef }> = [
  { kind: queueParkedKind, owner: { ...integrationQueueProducer, installation: null } },
]

/** One parked entry is one notice: settling is once, so a replayed publish updates its row instead of stacking another. */
export const queueParkedDedupeKey = (entryId: string): string => `queue.parked:${entryId}`.slice(0, 400)

/** What a parked integration says, and the person who asked for it. */
export interface ParkedIntegration {
  /** The `requestedBy` participant id: the person the result is reported to. */
  readonly participant: { readonly id: string }
  readonly title: string
  readonly body: string
  readonly thread: string
  readonly entry: string
  readonly status: ParkedStatus
}

/**
 * One neutral event, published as the integration-queue producer: a center stores it if one is loaded, and nothing
 * happens when it is not, so the queue never depends on the inbox. The entry and the thread message stay the record.
 */
export const publishParkedIntegration = (notice: ParkedIntegration): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const dedupeKey = queueParkedDedupeKey(notice.entry)
    return yield* NotificationKinds.publish({
      kind: queueParkedKind,
      payload: { entryId: notice.entry, status: notice.status },
      audience: { _tag: 'Participant', participant: notice.participant.id },
      eventId: dedupeKey.slice(0, 200),
      dedupeKey,
      subject: { kind: 'integration', id: notice.entry, thread: notice.thread },
      title: notice.title.slice(0, 200),
      body: notice.body.slice(0, 2_000),
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(
      withInvocation({
        participant: integrationQueueProducer,
        scope: { thread: notice.thread },
        correlationId: `integration-notification:${notice.entry}`,
      }),
      Effect.provideService(CallerGrant, undefined),
    )
  })
