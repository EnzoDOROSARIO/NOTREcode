import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { registered } from './registry.ts'

/** What the loop reads of `goals.get` (`@notrecode/goals`, called by id: the loop works without the goals plugin). */
const GoalOfThread = Schema.Struct({ goal: Schema.NullOr(Schema.Struct({ phase: Schema.String })) })
const decodeGoal = Schema.decodeUnknownOption(GoalOfThread)

/** The tools an agent working on an active goal must always see: finishing it, or saying why it cannot. */
const goalTools = ['goals.complete', 'goals.block'] as const

/**
 * Goal tools stay in the deferred catalog, except on a thread whose goal is active: there `goals.complete` and
 * `goals.block` are always loaded, so the agent never has to search for the way to end its goal. A failing read leaves
 * the tools deferred.
 */
export const activeGoalTools = (threadId: string) =>
  Effect.gen(function* () {
    if (!(yield* registered('goals.get'))) return []
    const kernel = yield* Kernel
    const read = decodeGoal(yield* kernel.invokeEncoded('goals.get', { threadId }))

    return Option.isSome(read) && read.value.goal?.phase === 'active' ? [...goalTools] : []
  }).pipe(Effect.catchCause(cause => Effect.as(Effect.logDebug('goals.get failed; goal tools stay deferred', cause), [])))
