import type { Participant } from '@maocode/kernel'
import type { FederatedParticipant } from './contracts.ts'

/** Wire identity to kernel identity: `onBehalfOf` keeps an agent's provenance when it acts for a human. */
export const participantFromWire = (participant: FederatedParticipant): Participant => {
  const parent = participant.onBehalfOf
  if (parent === undefined) {
    return participant.installation === undefined
      ? { id: participant.id, kind: participant.kind }
      : { id: participant.id, kind: participant.kind, installation: participant.installation }
  }
  const onBehalfOf =
    parent.installation === undefined ? { id: parent.id, kind: parent.kind } : { id: parent.id, kind: parent.kind, installation: parent.installation }
  return participant.installation === undefined
    ? { id: participant.id, kind: participant.kind, onBehalfOf }
    : { id: participant.id, kind: participant.kind, installation: participant.installation, onBehalfOf }
}

/** Kernel identity to wire identity; `installation` defaults to the sending installation. */
export const participantToWire = (participant: Participant, installation: string): FederatedParticipant => {
  const parent = participant.onBehalfOf
  const onBehalfOf =
    parent === undefined
      ? undefined
      : parent.installation === undefined
        ? { id: parent.id, kind: parent.kind }
        : { id: parent.id, kind: parent.kind, installation: parent.installation }
  const own = { id: participant.id, kind: participant.kind, installation: participant.installation ?? installation }
  return onBehalfOf === undefined ? own : { ...own, onBehalfOf }
}
