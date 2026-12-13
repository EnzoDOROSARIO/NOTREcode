import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type ReplayMarker, threadsReplay } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { runsList, runsTimeline } from './contracts.ts'

/** A replay reads the approvals of at most this many runs of the thread, the most recently updated. */
const runLimit = 100

/**
 * A thread's replay (`threads.replay`) learns from the journal what its messages do not hold: each time one of the
 * thread's runs waited for a person to approve a call, from the wait to the decision. An approval sits after the last
 * message posted before it asked, so the transcript at its marker is what the person saw when deciding.
 */
export const replayApprovals = whenLoaded(
  contribute(threadsReplay).finalize({
    name: 'runs-approvals',
    map: replay =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const runs = yield* kernel.invoke(runsList, { threadId: replay.thread, limit: runLimit })
        const timelines = yield* Effect.forEach(runs, run => kernel.invoke(runsTimeline, { runId: run.runId }), { concurrency: 4 })

        const approvals = timelines.flatMap(timeline =>
          timeline.entries.flatMap((entry): ReadonlyArray<ReplayMarker> => {
            if (entry.kind !== 'approval') return []
            const earlier = replay.markers.filter(marker => marker.at <= entry.startedAt)
            const before = earlier.at(-1)
            // The agent working in the thread asked: a run id is no one a person reads, and it splits one agent in two.
            const asker = earlier.findLast(marker => marker.actorKind === 'agent')
            return [
              {
                // The wait's key names one approval for the run's whole life: the id a URL keeps once it is decided.
                id: `approval:${timeline.run.runId}:${entry.name}`,
                kind: 'approval',
                seq: before?.seq ?? 0,
                at: Math.round(entry.startedAt),
                endAt: entry.endedAt === null ? null : Math.round(entry.endedAt),
                actor: asker?.actor ?? `run:${timeline.run.runId}`,
                actorKind: 'agent',
                label: entry.detail ?? entry.name,
                files: [],
                failed: entry.status === 'rejected',
                callId: null,
              },
            ]
          }),
        )
        if (approvals.length === 0) return replay
        const markers = [...replay.markers, ...approvals].toSorted((left, right) => left.at - right.at || left.seq - right.seq)
        return { ...replay, markers }
      }).pipe(Effect.orElseSucceed(() => replay)),
  }),
)
