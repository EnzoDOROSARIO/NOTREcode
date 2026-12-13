import { activityFailure, activityScan, type ActivityEntry, type ActivityLevel } from '@notrecode/activity/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { type Fire, triggersHistory } from './contracts.ts'

/**
 * A trigger that could not do its work (failed, or a delivery the signature check rejected) is an error; the reasons a
 * fire did not happen that a person can act on (rate limited, a loop, a guard that skipped it) warn; a fire that ran is
 * progress.
 */
const levelOf = (fire: Fire): ActivityLevel => {
  if (fire.outcome === 'failed' || fire.outcome === 'rejected') return 'error'
  if (fire.outcome === 'rateLimited' || fire.outcome === 'loop' || fire.outcome === 'skipped') return 'warn'
  return 'info'
}

/**
 * The triggers side of the activity seam: the newest fires as one entry each, with the reason the trigger recorded, so
 * "why did this wake an agent" is one line in the timeline.
 */
const scan = (input: typeof activityScan.input.Type) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const fires = yield* kernel.invoke(triggersHistory, { limit: input.limit })

    return fires
      .filter(fire => input.since === null || fire.at >= input.since)
      .map((fire): ActivityEntry => ({
        id: `trigger:${fire.id}`,
        kind: 'trigger',
        at: fire.at,
        level: levelOf(fire),
        title: `${fire.triggerName} ${fire.outcome}`,
        detail: fire.reason,
        thread: null,
        project: null,
        inspect: `notre triggers history --id ${fire.triggerId}`,
      }))
  }).pipe(Effect.withSpan('activity scan triggers'), Effect.mapError(activityFailure))

/** Contributed by the triggers plugin under kind `trigger`, only when the activity plugin is loaded too. */
export const triggerActivity = [whenLoaded(contribute(activityScan).impl({ name: 'triggers', match: { keys: ['trigger'] }, run: scan }))]
