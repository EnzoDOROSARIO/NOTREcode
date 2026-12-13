import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsKinds, runsList, RunStates } from '@notrecode/runs/contracts'
import { Clock, Duration, Effect, Option, Stream } from 'effect'
import type { ChildStatus, SettledStep } from './contracts.ts'

/** How long a child that ended may stay unreported before the tree counts as quiet anyway (a trigger that never fired). */
const reportGraceMillis = 30_000

/** A report marks its children reported and then starts the wake turn: one quiet look can fall between the two. */
const quietLooks = 2

/**
 * `delegation.settled`: the subagent tree under a coordinator thread, followed until it is quiet. A one-shot process (`notre
 * -p`) whose turn delegated ends before its subagents do; it reads this stream to follow each coordinator turn their
 * reports wake, one at a time — the next wake is looked for only when the reader pulls again — and exits once nothing works.
 */
export const settledSteps =
  <R>(deps: {
    /** The children a thread delegated to (`agent.children`): their run, and whether their report landed. */
    readonly children: (threadId: string) => Effect.Effect<ReadonlyArray<ChildStatus>, unknown, R>
    readonly pollEvery: Duration.Input
  }) =>
  (input: { readonly threadId: string; readonly after: string }): Stream.Stream<SettledStep, never, R | Kernel> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const childrenOf = (threadId: string) => deps.children(threadId).pipe(Effect.orElseSucceed((): ReadonlyArray<ChildStatus> => []))
        const runsOf = (threadId: string) => kernel.invoke(runsList, { threadId, limit: 50 }).pipe(Effect.orElseSucceed(() => []))
        // Any runtime's turn wakes a coordinator (`agent.run` starts the native loop's and every CLI runtime's), so a
        // runtime loaded later counts without this plugin naming it.
        const turnKinds = new Set(
          (yield* kernel.invoke(runsKinds, {}).pipe(Effect.orElseSucceed(() => []))).filter(kind => kind.startOperation === 'agent.run').map(kind => kind.kind),
        )

        /** A run of the tree is neither terminal nor parked, or a child ended and its report is still within its grace window. */
        const treeBusy = (threadId: string, now: number): Effect.Effect<boolean, never, R> =>
          Effect.gen(function* () {
            // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first busy child answers, the rest stay unread
            for (const child of yield* childrenOf(threadId)) {
              const runs = yield* runsOf(child.threadId)
              if (runs.some(run => !RunStates.isResting(run.state))) return true
              const own = runs.find(run => run.runId === child.runId)
              if (!child.reported && own !== undefined && RunStates.isTerminal(own.state) && now - own.updatedAt < reportGraceMillis) return true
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
          Effect.map(
            nextWake,
            Option.match({
              onNone: () => undefined,
              onSome: (runId): readonly [SettledStep, undefined] => [{ _tag: 'Woken', runId }, undefined],
            }),
          ),
        )

        const first: SettledStep = { _tag: 'Delegated', children: delegated.length }
        return Stream.concat(Stream.make(first), wakes)
      }),
    )
