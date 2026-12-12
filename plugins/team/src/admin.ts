import { Did } from '@notrecode/federation/contracts'
import { Effect, Schema } from 'effect'
import { type SignedRoster, type TeamAdminAction, type TeamInviteCode, type TeamMember, type TeamRoster, TeamFailure } from './contracts.ts'

/**
 * What an admin of a joined installation asks the owner to apply, and what the owner does with it. The installation that
 * created a team holds and signs the roster, so an admin elsewhere never edits a roster itself: it forwards the action
 * (`team.peer.admin`), the owner verifies that installation's role in the roster it currently holds, applies it, re-signs
 * and answers. Nothing is queued: an owner that does not answer is `unreachable`, and the caller retries later.
 */

/** What one action carries besides the team id: what the same local operation takes, minus what the owner derives. */
export type AdminIntent =
  | { readonly action: 'invite'; readonly ttlMs: number | undefined }
  | { readonly action: 'remove' | 'promote' | 'demote'; readonly member: string }

/** What the owner answers an admin action with: the re-signed roster, or the invite code it minted for `invite`. */
export type TeamAdminAnswer = TeamInviteCode | SignedRoster

const invitePayload = Schema.Struct({ ttlMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))) })
const memberPayload = Schema.Struct({ member: Did })

const unreadable = (action: TeamAdminAction, error: Schema.SchemaError) =>
  new TeamFailure({
    reason: 'invalid',
    message: `the ${action} an admin asked for is unreadable: ${error.message}`,
    hint: 'Both installations must run the same @notrecode/team contract; update the lagging one, then send the request again.',
  })

const skew = (asked: string, got: string) =>
  new TeamFailure({
    reason: 'invalid',
    message: `the owner answered a ${got} where this installation asked for a ${asked}`,
    hint: 'Both installations must run the same @notrecode/team contract; update the lagging one, then retry.',
  })

/** The wire side of an admin action: what it carries, how the owner reads it back, and how the caller reads the answer. */
export class TeamAdmin {
  /** The payload that travels for one action; an absent ttl never goes on the wire, so the invite payload is `{}`. */
  static readonly payloadOf = (intent: AdminIntent): Schema.Json =>
    intent.action === 'invite' ? (intent.ttlMs === undefined ? {} : { ttlMs: intent.ttlMs }) : { member: intent.member }

  /** Reads one action's payload back on the owner; a shape this installation cannot read names both sides, never guesses. */
  static readonly intentOf = (action: TeamAdminAction, input: Schema.Json): Effect.Effect<AdminIntent, TeamFailure> => {
    if (action === 'invite')
      return Effect.map(Schema.decodeUnknownEffect(invitePayload)(input).pipe(Effect.mapError(error => unreadable(action, error))), (payload): AdminIntent => ({
        action: 'invite',
        ttlMs: payload.ttlMs,
      }))
    return Effect.map(Schema.decodeUnknownEffect(memberPayload)(input).pipe(Effect.mapError(error => unreadable(action, error))), (payload): AdminIntent => ({
      action,
      member: payload.member,
    }))
  }

  /**
   * The caller installation's row in the owner's current roster, refused unless it is an admin: the owner's own check, so
   * a member — or an admin the owner demoted while the caller still holds an older signed roster — changes nothing.
   */
  static readonly requireAdmin = (options: {
    readonly roster: TeamRoster
    readonly installation: string
    readonly action: TeamAdminAction
  }): Effect.Effect<TeamMember, TeamFailure> => {
    const actor = options.roster.members.find(member => member.installation === options.installation)
    if (actor === undefined)
      return Effect.fail(
        new TeamFailure({
          reason: 'forbidden',
          message: `${options.installation} is not a member of ${options.roster.team}, so it cannot ${options.action}`,
          hint: 'Ask the team owner for an invite code (`notre team invite <team>`), then join it with `notre team join <url> <code>`.',
        }),
      )
    if (actor.role !== 'admin')
      return Effect.fail(
        new TeamFailure({
          reason: 'forbidden',
          message: `${options.installation} is a ${actor.role} of ${options.roster.team}, not an admin, so it cannot ${options.action}`,
          hint: 'Only an admin of a team changes its roster; ask the installation that created the team to promote this one (`notre team promote <team> <member>`), then retry.',
        }),
      )
    return Effect.succeed(actor)
  }

  /** The invite code an owner answers an `invite` with; any other answer is a contract skew, never a silent success. */
  static readonly inviteOf = (answer: TeamAdminAnswer): Effect.Effect<TeamInviteCode, TeamFailure> =>
    'code' in answer ? Effect.succeed(answer) : Effect.fail(skew('invite code', 'roster'))

  /** The re-signed roster an owner answers a roster change with; any other answer is a contract skew, never a silent success. */
  static readonly rosterOf = (answer: TeamAdminAnswer): Effect.Effect<SignedRoster, TeamFailure> =>
    'signature' in answer ? Effect.succeed(answer) : Effect.fail(skew('roster', 'invite code'))
}
