import { defineOperation } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { NotificationAudienceUnsupported, NotificationRecipient, RouteRequest } from '@maocode/runtime-contracts/notifications'
import { Schema } from 'effect'
import type { SignedRoster, TeamRole } from './contracts.ts'

/**
 * Who a notification event reaches when a team decides: its roster members. A roster member is an installation (its
 * did:key) and the participant that joined there, so the same participant id on two installations is two recipients.
 * A roster that does not verify against its owner key is refused, never read: an unsigned list of people is not a team.
 *
 * The Owner and Thread audiences belong to membership, which owns organizations and thread shares; the team plugin
 * answers them with `Unsupported` instead of guessing people it does not know.
 */

/** How many recipients one event may reach here; a wider audience is refused rather than truncated. */
export const teamAudienceLimit = 200

/** The roster members one team audience names: every member, or only one role when the event asks for it. */
export class TeamAudience {
  static readonly recipients = (options: {
    readonly signed: SignedRoster
    readonly verified: boolean
    readonly role: TeamRole | undefined
  }): ReadonlyArray<NotificationRecipient> =>
    options.verified
      ? options.signed.roster.members
          .filter(member => options.role === undefined || member.role === options.role)
          .map(member => ({ id: member.participant, kind: 'human', installation: member.installation }))
      : []

  /** A wider audience than this installation routes is refused, so nothing silently loses people at the edge. */
  static readonly overflow = (recipients: ReadonlyArray<NotificationRecipient>): boolean => recipients.length > teamAudienceLimit
}

/** An audience this installation refuses to guess, with the recovery path whoever publishes it can act on. */
export const teamAudienceUnsupported = (audience: string, message: string, hint: string) => new NotificationAudienceUnsupported({ audience, message, hint })

export const teamNotificationAudience = defineOperation({
  id: 'team.notificationAudience',
  kind: 'query',
  version: '1',
  description:
    'Resolve a Team notification audience through the signed roster of one team: each member installation and the participant that joined there, or only one role. Internal: the routing and inbox adapters ask it in-process when they publish, and it answers `Unsupported` for an audience the team plugin does not decide (Owner, Thread).',
  input: RouteRequest,
  output: Schema.Array(NotificationRecipient),
  error: NotificationAudienceUnsupported,
})

/**
 * In-process only: the router and the center ask it while they publish, and a transport caller must not enumerate a
 * team's members.
 */
export const teamNotificationAudienceExposure = exposeTools({
  name: 'team-notification-audience',
  entries: [
    {
      _tag: 'Internal',
      operation: teamNotificationAudience.id,
      reason:
        'The routing and inbox adapters resolve an audience in-process when they publish an event; a transport caller must not enumerate a team roster through it.',
    },
  ],
})
