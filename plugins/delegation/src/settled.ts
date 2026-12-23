import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsKinds, runsList, RunStates, type RunSummary } from '@notrecode/runs/contracts'
import { Clock, Duration, Effect, Option, Stream } from 'effect'
import type { SettledStep } from './contracts.ts'

/**
 * How long a step may be owed before the tree counts as quiet anyway: a report for a child that ended (a trigger that
 * never fired), or the wake after a report (a process that died between the two).
 */
const graceMillis = 30_000

/** A look reads the coordinator's turns before its children: a wake that starts between the two shows on the next look. */
const quietLooks = 2

/** What the follower reads of a child: its delegated run, and how far its report got. */
export interface FollowedChild {
  readonly threadId: string
  readonly runId: string
  /** When it was marked reported, which is before the coordinator's wake turn starts. */
  readonly reportedAt: number | null
  /** The wake that follows the report was tried: its turn exists by now, or none will come. */
  readonly wakeOver: boolean
  /** The later run whose bad end the coordinator was last told of (`wakeOver` says whether its wake was tried too). */
  readonly lateRun: string | null
}

/** A child's later run that ended badly after its result was reported: the coordinator is owed a notice and a wake for it. */
const lateWakeOwed = (child: FollowedChild, runs: ReadonlyArray<RunSummary>, now: number) => {
  const { reportedAt } = child
  if (reportedAt === null) return false
  const latest = runs
    .filter(run => run.runId !== child.runId && (run.state === 'failed' || run.state === 'cancelled') && run.updatedAt > reportedAt)
    .toSorted((left, right) => right.updatedAt - left.updatedAt)[0]

  return latest !== undefined && now - latest.updatedAt < graceMillis && !(child.lateRun === latest.runId && child.wakeOver)
}

/**
 * `delegation.settled`: the subagent tree under a coordinator thread, followed until it is quiet. A one-shot process (`notre
 * -p`) whose turn delegated ends before its subagents do; it reads this stream to follow each coordinator turn their
 * reports wake, one at a time — the next wake is looked for only when the reader pulls again — and exits once nothing works.
 */
export const settledSteps =
  <R>(deps: {
    /** The children a thread delegated to. */
    readonly children: (threadId: string) => Effect.Effect<ReadonlyArray<FollowedChild>, unknown, R>
    readonly pollEvery: Duration.Input
  }) =>
  (input: { readonly threadId: string; readonly after: string }): Stream.Stream<SettledStep, never, R | Kernel> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const childrenOf = (threadId: string) => deps.children(threadId).pipe(Effect.orElseSucceed((): ReadonlyArray<FollowedChild> => []))
        const runsOf = (threadId: string) => kernel.invoke(runsList, { threadId, limit: 50 }).pipe(Effect.orElseSucceed(() => []))
        // Any runtime's turn wakes a coordinator (`agent.run` starts the native loop's and every CLI runtime's), so a
        // runtime loaded later counts without this plugin naming it.
        const turnKinds = new Set(
          (yield* kernel.invoke(runsKinds, {}).pipe(Effect.orElseSucceed(() => []))).filter(kind => kind.startOperation === 'agent.run').map(kind => kind.kind),
        )

        /** A run of the tree is neither terminal nor parked, or a child's report, or the wake after it, is owed and within its grace window. */
        const treeBusy = (threadId: string, now: number): Effect.Effect<boolean, never, R> =>
          Effect.gen(function* () {
            // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first busy child answers, the rest stay unread
            for (const child of yield* childrenOf(threadId)) {
              const runs = yield* runsOf(child.threadId)
              if (runs.some(run => !RunStates.isResting(run.state))) return true
              const own = runs.find(run => run.runId === child.runId)
              if (child.reportedAt === null && own !== undefined && RunStates.isTerminal(own.state) && now - own.updatedAt < graceMillis) return true
              if (child.reportedAt !== null && !child.wakeOver && now - child.reportedAt < graceMillis) return true
              if (lateWakeOwed(child, runs, now)) return true
              if (yield* treeBusy(child.threadId, now)) return true
            }

            return false
          })

        const delegated = yield* childrenOf(input.threadId)
        if (delegated.length === 0) return Stream.empty
        const seen = new Set([input.after])
        const nextWake = Effect.gen(function* () {
          let quiet = 0
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each look follows the previous one's answer
          for (;;) {
            const woken = (yield* runsOf(input.threadId))
              .filter(run => turnKinds.has(run.kind) && !seen.has(run.runId))
              .toSorted((left, right) => left.createdAt - right.createdAt)[0]
            if (woken !== undefined) {
              seen.add(woken.runId)
              return Option.some(woken.runId)
            }
            quiet = (yield* treeBusy(input.threadId, yield* Clock.currentTimeMillis)) ? 0 : quiet + 1
            if (quiet >= quietLooks) return Option.none<string>()
            yield* Effect.sleep(deps.pollEvery)
          }
        }).pipe(Effect.withSpan('delegation wake wait', { attributes: { thread: input.threadId } }))
        const wakes = Stream.unfold(undefined, () =>
          Effect.map(nextWake, wake =>
            Option.getOrUndefined(Option.map(wake, (runId): readonly [SettledStep, undefined] => [{ _tag: 'Woken', runId }, undefined])),
          ),
        )

        const first: SettledStep = { _tag: 'Delegated', children: delegated.length }
        return Stream.concat(Stream.make(first), wakes)
      }),
    )
