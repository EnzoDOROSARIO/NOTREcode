import type { Participant } from '@notrecode/kernel/invocation'
import type { FederatedParticipant } from './contracts.ts'

/** Hops a request may vouch for beside its signed participant; bounds both wire mappings and the forged-chain check. */
const maxPeerChain = 8

const fromWire = (participant: FederatedParticipant, depth: number): Participant => {
  const own =
    participant.installation === undefined
      ? { id: participant.id, kind: participant.kind }
      : { id: participant.id, kind: participant.kind, installation: participant.installation }
  const parent = participant.onBehalfOf
  return parent === undefined || depth >= maxPeerChain ? own : { ...own, onBehalfOf: fromWire(parent, depth + 1) }
}

const toWire = (participant: Participant, installation: string, depth: number): FederatedParticipant => {
  const own = { id: participant.id, kind: participant.kind, installation: participant.installation ?? installation }
  const parent = participant.onBehalfOf
  // Only this installation's participants are vouched for on the wire; a chain that crosses installations is deferred.
  const vouched = parent !== undefined && (parent.installation === undefined || parent.installation === installation)
  return !vouched || depth >= maxPeerChain ? own : { ...own, onBehalfOf: toWire(parent, installation, depth + 1) }
}

/**
 * Peer identity on the wire: the whole `onBehalfOf` chain travels, each hop naming the installation that vouches for
 * it. Only the signed participant's own key was verified, so a hop must belong to the sending installation, never to
 * the receiving one: a peer could otherwise claim a local member and inherit their rights.
 */
export class ParticipantWire {
  /** Wire identity to kernel identity: no hop is dropped, each keeps the installation it names. */
  static readonly fromWire = (participant: FederatedParticipant): Participant => fromWire(participant, 0)

  /** Kernel identity to wire identity: hops this installation cannot vouch for are dropped, so provenance stops there. */
  static readonly toWire = (participant: Participant, installation: string): FederatedParticipant => toWire(participant, installation, 0)

  /** Why a request's delegation chain cannot be trusted, or `undefined` when it can. */
  static readonly forgedHop = (leaf: FederatedParticipant, local: string): string | undefined => {
    const vouching = leaf.installation ?? leaf.id
    let hop = leaf.onBehalfOf
    for (let depth = 1; hop !== undefined; depth += 1) {
      if (depth > maxPeerChain) return `the delegation chain is longer than ${maxPeerChain} hops`
      if (hop.installation === undefined) return `hop ${hop.id} is not vouched for by ${vouching}`
      if (hop.installation === local) return 'a hop claims this installation'
      if (hop.installation !== vouching) return `hop ${hop.id} is not vouched for by ${vouching}`
      hop = hop.onBehalfOf
    }
    return undefined
  }
}
