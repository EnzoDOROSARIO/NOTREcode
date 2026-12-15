import { type ActivityEntry, activityFailure, activityScan } from '@notrecode/activity/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { type HistorySession, serverHistory } from './contracts.ts'

/**
 * The `session` activity kind: one entry per past client session, over `server.history`. That read is @admin, so the
 * kind declares `server.history` in `activityKindReads` and `activity.list` withholds it from any caller whose grant
 * lacks it; this adapter only maps rows it was allowed to read. Nothing is stored for the timeline.
 */

/** `server.history` takes at most 200 rows; the timeline's own limit may be larger. */
const historyLimit = 200

const sessionEntry = (session: HistorySession): ActivityEntry => ({
  id: `session:${session.id}`,
  kind: 'session',
  at: session.openedAt,
  level: 'info',
  title: `${session.participant.id} connected via ${session.transport}`,
  detail: [
    `via ${session.via}`,
    ...(session.client?.name === undefined ? [] : [session.client.name]),
    ...(session.remoteAddress === null ? [] : [session.remoteAddress]),
    `${session.calls} calls`,
  ].join(' · '),
  thread: null,
  project: null,
  inspect: 'notre server history',
})

const scanSessions = (input: typeof activityScan.input.Type) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const { sessions } = yield* kernel.invoke(serverHistory, { limit: Math.min(input.limit, historyLimit) })

    return sessions
      .filter(session => input.since === null || session.openedAt >= input.since)
      .slice(0, input.limit)
      .map(sessionEntry)
  }).pipe(Effect.mapError(activityFailure))

/** `session`: who connected to this installation's server, how, and from where. One row per session, never per call. */
export const sessionActivity = [whenLoaded(contribute(activityScan).impl({ name: 'activity-sessions', match: { keys: ['session'] }, run: scanSessions }))]
