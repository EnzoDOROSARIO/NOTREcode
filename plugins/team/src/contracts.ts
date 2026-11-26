import { Did, HostUrl, ResourceId } from '@maocode/federation/contracts'
import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * A team is a signed roster of installations working on the same repository, with no central server. The installation
 * that created the team owns the roster and signs every version of it with its Ed25519 installation key; the others store
 * and verify that signature. Joining is an invite code the owner mints and a teammate pastes; the roster names the shared
 * repository as a normalised key, so `git@github.com:Acme/app.git` and `https://github.com/acme/app` are one team.
 *
 * Schema only: other plugins and clients import this entry without loading the store.
 */

const Name = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(120), Schema.isTrimmed())
const RepoKey = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(500))
const Participant = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200))

/**
 * What a member may do to the roster. Several admins are allowed; the installation that created the team edits the
 * roster either way, and at least one admin always remains.
 */
export const TeamRole = Schema.Literals(['admin', 'member'])
export type TeamRole = typeof TeamRole.Type

export const TeamMember = Schema.Struct({
  /** The member installation's did:key. The owner verifies it from the signed join request, never from the payload. */
  installation: Did,
  /** Where teammates reach that installation (its federation url). */
  url: HostUrl,
  /** The participant that joined there (a did, or the id the joining installation calls as). */
  participant: Participant,
  name: Name,
  role: TeamRole,
  joinedAt: Schema.Int,
})
export type TeamMember = typeof TeamMember.Type

/** One version of a team, as the owner signs it: `mao://<owner key>/team/<uuid>`. */
export const TeamRoster = Schema.Struct({
  team: ResourceId,
  name: Name,
  /** The normalised repository identity (`repo-key.ts`) every member shares. */
  repoKey: RepoKey,
  /** Bumped by every change the owner makes; a member keeps the newest version it saw. */
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  members: Schema.Array(TeamMember),
  issuedAt: Schema.Int,
})
export type TeamRoster = typeof TeamRoster.Type

export const SignedRoster = Schema.Struct({ roster: TeamRoster, signature: Schema.String })
export type SignedRoster = typeof SignedRoster.Type

/** One team as `team.list` answers it: the signed roster, whether its signature verifies here, and who owns it. */
export const TeamView = Schema.Struct({
  signed: SignedRoster,
  verified: Schema.Boolean,
  /** True when this installation created the team: it holds the roster and signs every version. */
  own: Schema.Boolean,
  /** The local project path a created team names; `null` on a joined one. */
  project: Schema.NullOr(Schema.String),
})
export type TeamView = typeof TeamView.Type

/** One refusal type with its recovery path. */
export class TeamFailure extends Schema.TaggedError<TeamFailure>()('TeamFailure', {
  reason: Schema.Literals(['storage', 'not-found', 'forbidden', 'no-remote', 'expired', 'invalid', 'unreachable']),
  message: Schema.String,
  hint: Schema.String,
}) {}

const team = ResourceId.annotate({ description: 'The team id (`mao://…/team/…`), as team.list shows it.' })
const member = Did.annotate({ description: "The member installation's did:key, as team.list shows it." })
const ttl = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 * 24 * 60 * 60 * 1_000 }))

export const teamCreate = defineOperation({
  id: 'team.create',
  kind: 'mutation',
  description:
    'Creates a team for the repository at `project`: reads its git/jj remote, normalises it into the shared repo key and signs the first roster with this installation’s Ed25519 key. This installation owns the roster. A project without a remote cannot join a team. Runs only when the user asked.',
  input: Schema.Struct({ project: Schema.NonEmptyString, name: Schema.optionalKey(Name) }),
  output: SignedRoster,
  error: TeamFailure,
})

export const teamInvite = defineOperation({
  id: 'team.invite',
  kind: 'mutation',
  description:
    'Mints a single-use invite code for a team the caller’s installation owns. The code is shown once, stored hashed, and expires (7 days by default). Whoever joins with it becomes a member; a code that was used or expired joins nothing. Runs only when the user asked.',
  input: Schema.Struct({ team, ttlMs: Schema.optionalKey(ttl) }),
  output: Schema.Struct({ team: ResourceId, code: Schema.String, expiresAt: Schema.Int }),
  error: TeamFailure,
})

export const teamJoin = defineOperation({
  id: 'team.join',
  kind: 'mutation',
  description:
    'Joins the team owned by the installation at `url` with an invite code: the request is signed by this installation, the owner adds the member and answers with the signed roster, which this installation verifies and stores. Runs only when the user asked.',
  input: Schema.Struct({ url: HostUrl, code: Schema.NonEmptyString, name: Schema.optionalKey(Name) }),
  output: SignedRoster,
  error: TeamFailure,
})

export const teamList = defineOperation({
  id: 'team.list',
  kind: 'query',
  description: 'The teams this installation created or joined, each with its signed roster and whether that signature verifies here.',
  input: Schema.Struct({}),
  output: Schema.Array(TeamView),
  error: TeamFailure,
})

export const teamLeave = defineOperation({
  id: 'team.leave',
  kind: 'mutation',
  description:
    'Leaves a team on this installation: forgets the joined team and its roster. Only the installation that created a team may end it, and only once it is the only member left. Runs only when the user asked.',
  input: Schema.Struct({ team }),
  output: Schema.Struct({ team: ResourceId, left: Schema.Boolean }),
  error: TeamFailure,
})

export const teamRemove = defineOperation({
  id: 'team.remove',
  kind: 'mutation',
  description:
    'Removes one member from a team this installation owns, bumps the roster version and re-signs it. Destructive: takes `confirm: true`. The owner cannot remove itself, and the last admin cannot be removed. Runs only when the user asked.',
  input: Schema.Struct({ team, member, confirm: Schema.Literal(true) }),
  output: SignedRoster,
  error: TeamFailure,
})

export const teamPromote = defineOperation({
  id: 'team.promote',
  kind: 'mutation',
  description:
    'Makes one member of a team this installation owns an admin, bumps the roster version and re-signs it. Only the installation that created the team changes roles. Runs only when the user asked.',
  input: Schema.Struct({ team, member }),
  output: SignedRoster,
  error: TeamFailure,
})

export const teamDemote = defineOperation({
  id: 'team.demote',
  kind: 'mutation',
  description:
    'Makes one admin of a team this installation owns a plain member, bumps the roster version and re-signs it. The last admin cannot be demoted: a team always has one. Runs only when the user asked.',
  input: Schema.Struct({ team, member }),
  output: SignedRoster,
  error: TeamFailure,
})

/**
 * Served to peers: a signed join request from the installation at `url`, carrying the code the owner minted. Resource-free
 * and reachable only through the signed federation channel (`peers.ask`). The owner takes the caller's installation did
 * from the verified request, never from this payload.
 */
export const teamPeerJoin = defineOperation({
  id: 'team.peer.join',
  kind: 'mutation',
  description:
    'Answers a peer joining a team this installation owns: checks the invite code (valid, unexpired, single use), adds the member, bumps the roster version and answers with the signed roster. Internal: people join with team.join, which calls this.',
  input: Schema.Struct({ code: Schema.NonEmptyString, url: HostUrl, participant: Participant, name: Name }),
  output: SignedRoster,
  error: TeamFailure,
})

/**
 * Served to peers: the signed roster of a team the caller's installation is a member of. Resource-free and reachable only
 * through the signed federation channel; a caller whose installation is not in the roster is refused.
 */
export const teamPeerRoster = defineOperation({
  id: 'team.peer.roster',
  kind: 'query',
  description:
    'Answers a member installation with the signed roster of its team. Internal: peers call it through the signed federation channel; a caller that is not in the roster gets `forbidden`.',
  input: Schema.Struct({ team }),
  output: SignedRoster,
  error: TeamFailure,
})

/** What a commit or a link resolves to: this thread, whether this installation holds it, and how to get it. */
export const TeamResolution = Schema.Struct({
  /** The ref as the caller passed it (`HEAD`, a revision, a `mao://` id or a served URL). */
  ref: Schema.String,
  /** The owner-keyed thread id the ref names, or null when the commit has no trailer and the ref is not a link. */
  thread: Schema.NullOr(ResourceId),
  /** `local`: this installation holds it; `held`: a peer does and this installation was granted read access; `none`: neither. */
  access: Schema.Literals(['local', 'held', 'none']),
  title: Schema.NullOr(Schema.String),
  /** What to do when `access` is `none`; null when the thread resolved here. */
  hint: Schema.NullOr(Schema.String),
})
export type TeamResolution = typeof TeamResolution.Type

/**
 * A commit or a link back to its thread. A commit carries the link as the `Maocode-Thread` trailer a workspace snapshot
 * or integrate stamps; a link is `mao://<owner key>/thread/<id>` itself, or a served UI URL that carries it. Read-only.
 */
export const teamResolve = defineOperation({
  id: 'team.resolve',
  kind: 'query',
  description:
    'Resolves a commit (`mao thread-of <commit>`) or a maocode thread link (pass the link instead of a commit) to the thread it names: reads the commit description with `jj log -r <ref> -T description`, falling back to `git log -1 --format=%B`, parses the `Maocode-Thread` trailer the team plugin stamps, and answers whether this installation holds the thread, a peer does, or nothing matches, with the next step. Read-only.',
  input: Schema.Struct({
    ref: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(2_000)).annotate({
      description: 'A revision (`HEAD`, a commit id, a bookmark) or a thread link (`mao://…/thread/…`, or the served UI URL that carries one).',
    }),
    project: Schema.optionalKey(Schema.String).annotate({
      description: 'The project whose commits are read; default: the project this call runs in.',
    }),
  }),
  output: TeamResolution,
  error: TeamFailure,
})

export const operations = [
  teamCreate,
  teamInvite,
  teamJoin,
  teamList,
  teamLeave,
  teamRemove,
  teamPromote,
  teamDemote,
  teamPeerJoin,
  teamPeerRoster,
  teamResolve,
] as const
