import { Verdict } from '@notrecode/kernel/contribution'
import { callerRootedAtOwner, CurrentInvocation, type Participant } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'

/** The person at the start of a chain, however many agents or automations acted in between. */
const rootOf = (participant: Participant): Participant => (participant.onBehalfOf === undefined ? participant : rootOf(participant.onBehalfOf))

/**
 * Who may use the keys of this machine and start programs with shared secrets: its owner and the agents that run here.
 * A paired device, a client with a token of its own and another installation are refused, whatever they were granted. A
 * device the owner named theirs has the owner's standing but still calls under its own key, so a chain that starts at a
 * person must start at `owner`. `use` opens the refusal: what is asked for.
 */
export const usedOnThisMachine = Effect.fn('key caller check')(function* (owner: string, use: string) {
  const root = rootOf((yield* CurrentInvocation).participant)
  if ((yield* callerRootedAtOwner) && (root.kind !== 'human' || root.id === owner)) return Verdict.allow

  return Verdict.deny(
    `${use} only by its owner and the agents that run on it, not from a paired device or another client; run the command on the machine itself`,
  )
})
