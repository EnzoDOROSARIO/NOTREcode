import type { Participant } from '@notrecode/kernel/invocation'

/**
 * Rights travel with the person: an agent acting for someone has that person's rights, never more. A participant
 * another installation vouches for (`installation` set) stops the walk: only its own key was verified, so a remote
 * chain can never claim a local member's rights.
 *
 * Its own file: the page needs it when it starts, and the policy beside it is the server's.
 */
export const subjectOf = (participant: Participant): Participant =>
  participant.onBehalfOf === undefined || participant.installation !== undefined ? participant : subjectOf(participant.onBehalfOf)
