import { Schema } from 'effect'
import type { Participant, ParticipantKind } from './invocation.ts'
import { participantKinds } from './vocabulary.ts'

/** Hops kept when walking a chain: bounds a cycle or a runaway re-delegation. */
export const maxChainDepth = 16

/** The participant first, then whoever it acts for, up to the principal. */
export const delegationChain = (participant: Participant): ReadonlyArray<Participant> => {
  const hops: Array<Participant> = []
  for (let hop: Participant | undefined = participant; hop !== undefined && hops.length < maxChainDepth; hop = hop.onBehalfOf) hops.push(hop)
  return hops
}

/** The root of the chain: the person (or service) every hop ultimately acts for. */
export const principalOf = (participant: Participant): Participant => delegationChain(participant).at(-1) ?? participant

/**
 * A participant as plain JSON: a type alias (an interface gets no implicit index signature), so a value of this type is
 * assignable to `Schema.Json` and can be journaled in a run input without a cast.
 */
export type ParticipantJson = {
  readonly id: string
  readonly kind: ParticipantKind
  readonly installation?: string
  readonly onBehalfOf?: ParticipantJson
}

export const ParticipantSchema: Schema.Codec<ParticipantJson> = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(participantKinds),
  installation: Schema.optionalKey(Schema.String),
  onBehalfOf: Schema.optionalKey(Schema.suspend((): Schema.Codec<ParticipantJson> => ParticipantSchema)),
})
