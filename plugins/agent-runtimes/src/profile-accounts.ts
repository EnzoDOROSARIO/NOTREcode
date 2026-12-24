import { agentsGet } from '@notrecode/agent-loop/contracts'
import type { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option } from 'effect'

/** The profile a turn carried, for the turn that follows it: the same agent, so the same brief and the same accounts. */
export const profileOf = (turn: Option.Option<Pick<ExternalTurnInput, 'profile'>>): Pick<ExternalTurnInput, 'profile'> =>
  Option.match(turn, { onNone: () => ({}), onSome: ({ profile }) => (profile === undefined ? {} : { profile }) })

/**
 * The profile a retry keeps: the turn's journaled profile unless its saved agent is gone (`AgentNotFound`). Any other
 * failed `agents.get` (a guard, a plugin reload) keeps it; `agent.run` reads the agent again then and refuses the turn
 * with its reason if it still cannot. Never fails.
 */
export const profileUnlessDeleted = Effect.fn('profile keep')(function* (
  turn: Option.Option<Pick<ExternalTurnInput, 'profile'>>,
): Effect.fn.Return<Pick<ExternalTurnInput, 'profile'>, never, Kernel> {
  const kept = profileOf(turn)
  if (kept.profile === undefined) return kept
  const kernel = yield* Kernel
  const deleted = yield* kernel.invoke(agentsGet, { id: kept.profile }).pipe(
    Effect.as(false),
    Effect.catchTag('AgentNotFound', () => Effect.succeed(true)),
    Effect.catchCause(() => Effect.succeed(false)),
  )

  return deleted ? {} : kept
})
