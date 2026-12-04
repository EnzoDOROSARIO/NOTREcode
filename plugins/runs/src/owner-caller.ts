import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation } from '@maocode/kernel'
import { Effect } from 'effect'

/**
 * Whether the caller is the installation owner: the person at this keyboard, or the owner's own credential as a server
 * knows it. A transport caller that carries a grant or a live session is a paired device, an agent or a guest; a
 * participant acting for another installation, or on someone's behalf (a trigger, a delegation), is not the owner
 * either. Every owner-only decision in this plugin reads this one check.
 */
export const ownerCaller: Effect.Effect<boolean> = Effect.gen(function* () {
  if (yield* CallerOwner) return true
  if ((yield* CallerGrant) !== undefined) return false
  if ((yield* CallerSession) !== undefined) return false
  const { participant } = yield* CurrentInvocation
  if (participant.installation !== undefined || participant.onBehalfOf !== undefined) return false
  return participant.kind === 'human'
})
