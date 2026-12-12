import { HostUrl, ResourceIds } from '@notrecode/federation/contracts'
import { Option, Result, Schema } from 'effect'
import { TeamFailure } from './contracts.ts'

/**
 * A team link is what a teammate pastes to join: `notre://<owner key>/team/<uuid>?at=<owner url>`. The team id already
 * names the owner installation's key, so the link adds no secret; the `?at=` half says where that installation answers,
 * which is the one thing a key cannot carry. It is deliberately not a `ResourceId`: a resource id is the roster's name,
 * a link is a name plus a place to reach it.
 */

/** The marker that separates the team id from the owner's address; a url never contains it twice. */
const at = '?at='

export interface ParsedTeamLink {
  /** `notre://<owner key>/team/<uuid>`, as `team.list` shows it. */
  readonly team: string
  /** Where the owning installation answers peer calls. */
  readonly url: string
}

const unreadable = (link: string, why: string) =>
  new TeamFailure({
    reason: 'invalid',
    message: `${why}: ${link}`,
    hint: 'A team link looks like `notre://<owner key>/team/<id>?at=<url>`; ask a teammate to print it (`notre team link <team>`), or join the team with its owner url and an invite code (`notre team join <url> <code>`).',
  })

export class TeamLink {
  /** The link of one team, printed by `team.link` and pasted into `team.join`. */
  static readonly format = (options: { readonly team: string; readonly url: string }): string => `${options.team}${at}${options.url}`

  /**
   * A link back to the team it names and the address it reaches, or a refusal naming the shape a link has. Parsed here
   * rather than by the resource parser: the `?at=` half is exactly what a resource id refuses, and a join must say that
   * instead of answering that no such team exists.
   */
  static readonly parse = (link: string): Result.Result<ParsedTeamLink, TeamFailure> => {
    const trimmed = link.trim()
    const cut = trimmed.indexOf(at)
    if (cut < 0) return Result.fail(unreadable(trimmed, 'this link names no owner url, so nothing would be reached'))
    const team = trimmed.slice(0, cut)
    const url = trimmed.slice(cut + at.length)
    const parsed = ResourceIds.parseAny(team)
    if (parsed === undefined || parsed.kind !== 'team')
      return Result.fail(unreadable(trimmed, 'this link names no team this installation could verify, so its roster would have no owner key to check'))
    if (Option.isNone(Schema.decodeUnknownOption(HostUrl)(url)))
      return Result.fail(unreadable(trimmed, 'this link names no address the owner installation answers at'))
    return Result.succeed({ team, url })
  }
}
