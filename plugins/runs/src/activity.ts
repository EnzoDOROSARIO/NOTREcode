import { activityFailure, activityScan, type ActivityEntry, type ActivityLevel } from '@notrecode/activity/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { type RunSummary, runsList } from './contracts.ts'

/**
 * A failed run is the loudest thing on the timeline; a cancelled one and a run parked on a decision asked for a person
 * and got nothing, so they warn; everything else is progress.
 */
const levelOf = (run: RunSummary): ActivityLevel => {
  if (run.state === 'failed') return 'error'
  if (run.state === 'cancelled' || run.pendingApproval !== null) return 'warn'
  return 'info'
}

/** `agent.turn` reads as `agent turn`: the title is one line a person scans, not an operation id. */
const titleOf = (run: RunSummary): string => `${run.kind.replaceAll('.', ' ')} ${run.state}`

/**
 * The runs side of the activity seam: the newest runs as one entry each, at the time each last moved. An agent turn is a
 * run of kind `agent.turn`, so turns are listed here without a second store or a second read.
 */
const scan = (input: typeof activityScan.input.Type) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { limit: input.limit })

    return runs
      .filter(run => input.since === null || run.updatedAt >= input.since)
      .map((run): ActivityEntry => ({
        id: `run:${run.runId}`,
        kind: 'run',
        at: run.updatedAt,
        level: levelOf(run),
        title: titleOf(run),
        detail: run.reason,
        thread: run.threadId,
        project: null,
        inspect: `notre runs show ${run.runId}`,
      }))
  }).pipe(Effect.withSpan('activity scan runs'), Effect.mapError(activityFailure))

/** Contributed by the runs plugin under kind `run`, only when the activity plugin is loaded too. */
export const runActivity = [whenLoaded(contribute(activityScan).impl({ name: 'runs', match: { keys: ['run'] }, run: scan }))]
