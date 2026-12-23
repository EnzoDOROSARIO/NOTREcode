import { NotificationKinds } from '@notrecode/runtime-contracts/notifications'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Effect } from 'effect'
import type { FleetHost } from './contracts.ts'
import type { HostRecord } from './host-roster.ts'
import { asFleetProducer, hostAwayKind } from './notification.ts'

/** What one look at the roster finds to say: hosts to tell the owner about, and hosts whose earlier word no longer holds. */
interface AwayNews {
  readonly gone: ReadonlyArray<FleetHost>
  readonly settled: ReadonlyArray<{ readonly id: string; readonly told: boolean }>
}

/**
 * One notice per absence. A host counts as away from the later of its last connection and `watchedSince`, because after
 * a server restart every worker needs a moment to rejoin. A paused host, a drained one, one that never joined and one
 * outside its allowed hours are away on purpose; when its hours start, the wait starts with them.
 */
const news = (input: {
  readonly hosts: ReadonlyArray<FleetHost>
  readonly awayOf: (id: string) => HostRecord['away']
  readonly watchedSince: number
  readonly afterMs: number
  readonly now: number
}): AwayNews => ({
  gone: input.hosts.filter(
    host =>
      !host.connected &&
      !host.paused &&
      host.hours?.open !== false &&
      host.lastSeenAt > 0 &&
      input.awayOf(host.id) === null &&
      input.now - Math.max(host.lastSeenAt, input.watchedSince, host.hours?.since ?? 0) >= input.afterMs,
  ),
  settled: input.hosts.flatMap(host => {
    const away = input.awayOf(host.id)
    if (away === null) return []
    // A pause set after the notice answers it; a drained host stays expected until it is back.
    return host.connected || (away === 'told' && host.paused) ? [{ id: host.id, told: away === 'told' }] : []
  }),
})

const dedupeKeyOf = (id: string) => `fleet.hostAway:${id}`

/** Tells the owner, answering whether a notice center took it: one that did not is told again at the next look. */
const tell = (host: FleetHost) => {
  const label = host.name === '' ? host.id : host.name
  const absence = host.absence

  return asFleetProducer(
    NotificationKinds.publish({
      kind: hostAwayKind,
      payload: { host: host.id, lastSeenAt: host.lastSeenAt },
      audience: { _tag: 'Owner' },
      // One absence, one event: a second look at the same absence cannot add a row.
      eventId: `${dedupeKeyOf(host.id)}:${String(host.lastSeenAt)}`,
      occurredAt: WallClock.currentTimeMillis(),
      subject: { kind: 'host', id: host.id, label },
      title: `${label} is offline and takes no fleet work`,
      body: absence === null ? '' : `${absence.sentence} ${absence.next} ${absence.command}`,
      groupKey: dedupeKeyOf(host.id),
      dedupeKey: dedupeKeyOf(host.id),
    }),
    host.id,
  ).pipe(Effect.map(receipt => receipt._tag === 'Accepted'))
}

/** Closes the notice of a host that came back, was paused or was forgotten. */
const settle = (id: string) =>
  asFleetProducer(
    NotificationKinds.resolve({ kind: hostAwayKind, dedupeKey: dedupeKeyOf(id), resolution: 'resolved', resolvedAt: WallClock.currentTimeMillis() }),
    id,
  )

export const HostAway = { news, tell, settle }
