import { KeyIdentities, LocalInstallation } from '@maocode/federation'
import { FederatedRequest, type PeerError, ResourceIds, allowPeerOperations, peersAsk } from '@maocode/federation/contracts'
import { contribute, CurrentInvocation, definePlugin, type InvokeError, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { ChildProcessSpawner } from 'effect/process'
import { Clock, Effect, Option, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  SignedRoster,
  type TeamMember,
  type TeamRole,
  type TeamRoster,
  TeamFailure,
  teamCreate,
  teamDemote,
  teamInvite,
  teamJoin,
  teamLeave,
  teamList,
  teamPeerJoin,
  teamPeerRoster,
  teamPromote,
  teamRemove,
  teamResolve,
  operations,
} from './contracts.ts'
import { CommitLinks } from './commit-links.ts'
import { Resolve } from './resolve.ts'
import { Roster, readRepoKey } from './roster.ts'
import { makeTeamStore, migrateTeam, type TeamRow } from './store.ts'

const defaultInviteTtlMs = 7 * 24 * 60 * 60 * 1_000

const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
const hashCode = (code: string) => Effect.promise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))).pipe(Effect.map(toHex))
const newCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return `mt_${btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')}`
}

const failure = (reason: TeamFailure['reason'], message: string, hint: string) => new TeamFailure({ reason, message, hint })

const decodeRoster = (value: Schema.Json) =>
  Effect.mapError(Schema.decodeUnknownEffect(SignedRoster)(value), () =>
    failure(
      'invalid',
      'the team owner answered with a roster this installation cannot read',
      'Both installations must run the same @maocode/team contract; update the lagging one and join again.',
    ),
  )

/** A peer call's failure, mapped at the call site: the owner's own refusal keeps its reason and hint. */
const asTeamFailure =
  (operation: string) =>
  (error: PeerError | InvokeError): TeamFailure => {
    switch (error._tag) {
      case 'PeerCallFailed': {
        const host = Schema.decodeUnknownOption(TeamFailure)(error.error)
        return Option.match(host, {
          onNone: () => failure('unreachable', `the owner installation refused ${operation}: ${JSON.stringify(error.error).slice(0, 300)}`, error.hint),
          onSome: refused => refused,
        })
      }
      case 'HostUnreachable':
        return failure('unreachable', `${error.url} could not be reached: ${error.reason}`, error.hint)
      case 'OperationDenied':
      case 'ApprovalRequired':
        return failure('forbidden', `${operation} was refused: ${error.reason}`, error.hint ?? 'Ask the installation that owns the team to allow it.')
      case 'InvalidInput':
        return failure('invalid', error.message, error.hint ?? 'Check the invite code and the owner url, then retry.')
      case 'ResolutionError':
        return failure(
          'unreachable',
          `${operation} needs the federation plugin on this installation: ${error.message}`,
          error.hint ?? 'Enable federation (plugins.builtin.federation.enabled), then retry.',
        )
      case 'PlanDrift':
        return failure(
          'invalid',
          `${operation} is pinned to a plan this kernel no longer has (${error.expected} → ${error.actual})`,
          'Re-run without a pinned plan, then retry.',
        )
      case 'UnknownResource':
      case 'InvalidRecord':
        return failure('unreachable', `${operation} failed: ${error.reason}`, error.hint)
      case 'FederationStorageFailure':
        return failure('unreachable', `${operation} failed: ${error.message}`, error.hint)
    }
  }

/**
 * A team is a signed peer roster of installations working on the same repository: no central server, no account. The
 * installation that created a team owns the roster, signs every version and mints single-use invite codes; a teammate
 * joins by pasting a code, verifies the signed roster itself and keeps it. Reading a roster over federation is allowed to
 * members; changing one only happens on the owning installation, never through a federated call. Off by default: the
 * runtime registers it with `enabledByDefault: false`, and every operation starts in `@admin`.
 */
export const teamPlugin = definePlugin({
  id: 'team',
  version: '0.1.0',
  operations,
  setup: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrateTeam
    const store = makeTeamStore({ sql })
    const identities = yield* KeyIdentities
    const local = yield* LocalInstallation
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const now = Clock.currentTimeMillis
    const writes = yield* Semaphore.make(1)
    /** One roster write at a time in this process, so two joins cannot both see the same free invite code. */
    const write = <A, E, R>(effect: Effect.Effect<A, E, R>) => Semaphore.withPermit(writes)(effect)

    /** Local-only operations: a peer's signed call must never edit a roster. */
    const requireLocal = Effect.gen(function* () {
      const peer = yield* Effect.serviceOption(FederatedRequest)
      if (Option.isNone(peer)) return
      return yield* failure(
        'forbidden',
        'a team roster changes only on the installation that owns it; a peer call cannot edit one',
        'Run the command there, or ask the team owner to change its roster.',
      )
    })

    const caller = () =>
      Effect.map(CurrentInvocation, invocation => ({
        participant: invocation.participant.id,
        installation: invocation.participant.installation ?? invocation.participant.id,
      }))

    const teamRow = (team: string) =>
      Effect.flatMap(store.team(team), row =>
        Option.isNone(row)
          ? Effect.fail(
              failure('not-found', `no team ${team} on this installation`, 'List teams with `mao team list`, or join one with `mao team join <url> <code>`.'),
            )
          : Effect.succeed(row.value),
      )

    const requireCreator = (row: TeamRow) =>
      row.own
        ? Effect.void
        : Effect.fail(
            failure(
              'forbidden',
              `${row.team} is owned by ${row.owner}, not this installation`,
              'Only the installation that created the team edits its roster; ask its owner.',
            ),
          )

    const rosterFrom = (row: TeamRow) =>
      Effect.map(store.members(row.team), (members): TeamRoster => ({
        team: row.team,
        name: row.name,
        repoKey: row.repoKey,
        version: row.version,
        members,
        issuedAt: row.issuedAt,
      }))

    /** The roster a mutation starts from: a stored signature that no longer verifies is a refusal, never a silent rewrite. */
    const currentRoster = (row: TeamRow) =>
      Effect.gen(function* () {
        const roster = yield* rosterFrom(row)
        const verified = yield* Roster.verify({ identities, signed: { roster, signature: row.signature } })
        if (verified) return roster
        return yield* failure(
          'invalid',
          `the roster of ${row.team} does not verify against its owner key`,
          'The stored copy changed outside this installation; join the team again for a fresh signed roster, or recreate the team.',
        )
      })

    const nextVersion = (roster: TeamRoster, at: number, members: ReadonlyArray<TeamMember>): TeamRoster => ({
      ...roster,
      version: roster.version + 1,
      issuedAt: at,
      members,
    })

    /** Signs one roster version here (the owning installation only) and stores it with its members. */
    const persist = (options: { readonly row: TeamRow; readonly roster: TeamRoster }) =>
      Effect.gen(function* () {
        const signed = yield* Roster.sign({ identity: local.identity, roster: options.roster })
        yield* store.saveRoster({
          row: {
            ...options.row,
            name: signed.roster.name,
            repoKey: signed.roster.repoKey,
            version: signed.roster.version,
            signature: signed.signature,
            issuedAt: signed.roster.issuedAt,
          },
          members: signed.roster.members,
        })
        return signed
      })

    const create = (input: typeof teamCreate.input.Type) =>
      Effect.gen(function* () {
        yield* requireLocal
        const who = yield* caller()
        return yield* write(
          Effect.gen(function* () {
            const repoKey = yield* readRepoKey({ project: input.project, spawner })
            const existing = (yield* store.teams()).find(row => row.own && row.repoKey === repoKey)
            if (existing !== undefined)
              return yield* failure(
                'invalid',
                `this installation already owns team ${existing.team} for ${repoKey}`,
                'List it with `mao team list`, invite with `mao team invite <team>`, or join the existing team instead of creating a second one.',
              )
            const at = yield* now
            const roster: TeamRoster = {
              team: ResourceIds.of({ owner: local.identity.did, kind: 'team', id: crypto.randomUUID() }),
              name: input.name ?? repoKey.slice(repoKey.lastIndexOf('/') + 1),
              repoKey,
              version: 1,
              issuedAt: at,
              members: [{ installation: local.identity.did, url: local.url, participant: who.participant, name: who.participant, role: 'admin', joinedAt: at }],
            }
            const signed = yield* Roster.sign({ identity: local.identity, roster })
            yield* store.saveRoster({
              row: {
                team: roster.team,
                owner: local.identity.did,
                own: true,
                project: input.project,
                name: roster.name,
                repoKey,
                version: roster.version,
                signature: signed.signature,
                issuedAt: at,
                createdAt: at,
              },
              members: signed.roster.members,
            })
            return signed
          }),
        )
      })

    const invite = (input: typeof teamInvite.input.Type) =>
      Effect.gen(function* () {
        yield* requireLocal
        return yield* write(
          Effect.gen(function* () {
            const row = yield* teamRow(input.team)
            yield* requireCreator(row)
            const at = yield* now
            yield* store.pruneInvites(at)
            const code = newCode()
            const expiresAt = at + (input.ttlMs ?? defaultInviteTtlMs)
            yield* store.putInvite({ codeHash: yield* hashCode(code), team: row.team, createdAt: at, expiresAt, usedAt: null })
            return { team: row.team, code, expiresAt }
          }),
        )
      })

    const join = (input: typeof teamJoin.input.Type) =>
      Effect.gen(function* () {
        yield* requireLocal
        const who = yield* caller()
        const kernel = yield* Kernel
        const answer = yield* kernel
          .invoke(peersAsk, {
            url: input.url,
            operation: teamPeerJoin.id,
            input: { code: input.code, url: local.url, participant: who.participant, name: input.name ?? who.participant },
          })
          .pipe(Effect.mapError(asTeamFailure(teamPeerJoin.id)))
        const signed = yield* decodeRoster(answer)
        const owner = Roster.ownerOfTeam(signed.roster.team)
        if (owner === undefined)
          return yield* failure(
            'invalid',
            `${signed.roster.team} does not name an owner installation key`,
            'The owner answered with a team id this installation cannot verify; update both installations.',
          )
        const verified = yield* Roster.verify({ identities, signed })
        if (!verified)
          return yield* failure(
            'invalid',
            `the roster of ${signed.roster.team} does not verify against ${owner}`,
            'The answer is not signed by the key its team id names: retry, and update both installations if it keeps failing.',
          )
        const mine = signed.roster.members.find(member => member.installation === local.identity.did)
        if (mine === undefined)
          return yield* failure(
            'invalid',
            `the roster the owner answered with does not list this installation (${local.identity.did})`,
            'Ask the owner for a new invite code and join again.',
          )
        const at = yield* now
        yield* write(
          store.saveRoster({
            row: {
              team: signed.roster.team,
              owner,
              own: false,
              project: null,
              name: signed.roster.name,
              repoKey: signed.roster.repoKey,
              version: signed.roster.version,
              signature: signed.signature,
              issuedAt: signed.roster.issuedAt,
              createdAt: at,
            },
            members: signed.roster.members,
          }),
        )
        return signed
      })

    const list = () =>
      Effect.gen(function* () {
        const rows = yield* store.teams()
        return yield* Effect.forEach(rows, row =>
          Effect.gen(function* () {
            const roster = yield* rosterFrom(row)
            const signed = { roster, signature: row.signature }
            return { signed, verified: yield* Roster.verify({ identities, signed }), own: row.own, project: row.project }
          }),
        )
      })

    const leave = (input: typeof teamLeave.input.Type) =>
      Effect.gen(function* () {
        yield* requireLocal
        return yield* write(
          Effect.gen(function* () {
            const row = yield* teamRow(input.team)
            if (row.own) {
              const roster = yield* currentRoster(row)
              if (roster.members.length > 1)
                return yield* failure(
                  'forbidden',
                  `${input.team} still has ${roster.members.length} members`,
                  'Remove the other members first (`mao team remove <team> <member>`); the installation that owns a team ends it once it is alone.',
                )
            }
            yield* store.deleteTeam(row.team)
            return { team: row.team, left: true }
          }),
        )
      })

    const remove = (input: typeof teamRemove.input.Type) =>
      Effect.gen(function* () {
        yield* requireLocal
        return yield* write(
          Effect.gen(function* () {
            const row = yield* teamRow(input.team)
            yield* requireCreator(row)
            const roster = yield* currentRoster(row)
            const target = roster.members.find(member => member.installation === input.member)
            if (target === undefined)
              return yield* failure('not-found', `${input.member} is not a member of ${input.team}`, 'List the members with `mao team list`.')
            if (input.member === local.identity.did)
              return yield* failure(
                'forbidden',
                'the installation that owns the roster cannot remove itself',
                'Leave the team instead (`mao team leave <team>`); that is only possible once it is the last member.',
              )
            const admins = roster.members.filter(member => member.role === 'admin').length
            if (target.role === 'admin' && admins === 1)
              return yield* failure(
                'invalid',
                `removing ${input.member} would leave ${input.team} with no admin`,
                'Promote another member to admin first (`mao team promote <team> <member>`), then remove this one.',
              )
            const at = yield* now
            return yield* persist({
              row,
              roster: nextVersion(
                roster,
                at,
                roster.members.filter(member => member.installation !== input.member),
              ),
            })
          }),
        )
      })

    const setRole = (input: { readonly team: string; readonly member: string; readonly role: TeamRole }) =>
      Effect.gen(function* () {
        yield* requireLocal
        return yield* write(
          Effect.gen(function* () {
            const row = yield* teamRow(input.team)
            yield* requireCreator(row)
            const roster = yield* currentRoster(row)
            const target = roster.members.find(member => member.installation === input.member)
            if (target === undefined)
              return yield* failure('not-found', `${input.member} is not a member of ${input.team}`, 'List the members with `mao team list`.')
            if (target.role === input.role) return { roster, signature: row.signature }
            const admins = roster.members.filter(member => member.role === 'admin').length
            if (target.role === 'admin' && admins === 1)
              return yield* failure(
                'invalid',
                `the last admin of ${input.team} cannot be demoted`,
                'Promote another member to admin first (`mao team promote <team> <member>`); a team always has at least one admin.',
              )
            const at = yield* now
            const members = roster.members.map(member => (member.installation === input.member ? { ...member, role: input.role } : member))
            return yield* persist({ row, roster: nextVersion(roster, at, members) })
          }),
        )
      })

    const peerJoin = (input: typeof teamPeerJoin.input.Type) =>
      write(
        Effect.gen(function* () {
          const who = yield* caller()
          const at = yield* now
          const codeHash = yield* hashCode(input.code)
          const found = yield* store.invite(codeHash)
          if (Option.isNone(found))
            return yield* failure('invalid', 'no team invitation matches this code', 'Ask the team owner for a fresh code (`mao team invite <team>`).')
          const invite = found.value
          if (invite.usedAt !== null)
            return yield* failure(
              'forbidden',
              'this invitation code was already used',
              'Every code joins one installation once; ask the team owner for a new one.',
            )
          if (invite.expiresAt <= at)
            return yield* failure('expired', 'this invitation code expired', 'Ask the team owner for a new one (`mao team invite <team>`).')
          const row = yield* teamRow(invite.team)
          yield* requireCreator(row)
          const roster = yield* currentRoster(row)
          if (roster.members.some(member => member.installation === who.installation))
            return yield* failure(
              'forbidden',
              `${who.installation} is already a member of ${row.team}`,
              'List the members with `mao team list` on the owning installation.',
            )
          const claimed = yield* store.useInvite({ codeHash, at })
          if (!claimed)
            return yield* failure(
              'forbidden',
              'this invitation code was already used',
              'Every code joins one installation once; ask the team owner for a new one.',
            )
          const member: TeamMember = {
            installation: who.installation,
            url: input.url,
            participant: input.participant,
            name: input.name,
            role: 'member',
            joinedAt: at,
          }
          return yield* persist({ row, roster: nextVersion(roster, at, [...roster.members, member]) })
        }),
      )

    const peerRoster = (input: typeof teamPeerRoster.input.Type) =>
      Effect.gen(function* () {
        const who = yield* caller()
        const row = yield* teamRow(input.team)
        const roster = yield* currentRoster(row)
        if (!roster.members.some(member => member.installation === who.installation))
          return yield* failure(
            'forbidden',
            `${who.installation} is not a member of ${input.team}`,
            'Ask the team owner for an invite code (`mao team invite <team>`), then join it with `mao team join <url> <code>`.',
          )
        return { roster, signature: row.signature }
      })

    return [
      contribute(teamCreate).impl({ name: 'roster', strength: 'default', run: create }),
      contribute(teamInvite).impl({ name: 'roster', strength: 'default', run: invite }),
      contribute(teamJoin).impl({ name: 'roster', strength: 'default', run: join }),
      contribute(teamList).impl({ name: 'roster', strength: 'default', run: list }),
      contribute(teamLeave).impl({ name: 'roster', strength: 'default', run: leave }),
      contribute(teamRemove).impl({ name: 'roster', strength: 'default', run: remove }),
      contribute(teamPromote).impl({ name: 'roster', strength: 'default', run: input => setRole({ ...input, role: 'admin' }) }),
      contribute(teamDemote).impl({ name: 'roster', strength: 'default', run: input => setRole({ ...input, role: 'member' }) }),
      contribute(teamPeerJoin).impl({ name: 'roster', strength: 'default', run: peerJoin }),
      contribute(teamPeerRoster).impl({ name: 'roster', strength: 'default', run: peerRoster }),
      contribute(teamResolve).impl({
        name: 'resolve',
        strength: 'default',
        run: input => Resolve.resolve({ input, installation: local.identity.did, spawner }),
      }),
      whenLoaded(allowPeerOperations({ name: 'team', entries: [{ operation: teamPeerJoin.id }, { operation: teamPeerRoster.id }] })),
      // The commit link: a workspace snapshot or integrate stamps `Maocode-Thread: mao://<this installation>/thread/<id>`.
      ...CommitLinks.contributions({ owner: local.identity.did }),
      whenLoaded(
        exposeTools({
          name: 'team',
          entries: [
            { _tag: 'Tool', operation: teamCreate.id, cli: { path: ['team', 'create'], positional: ['project'] } },
            { _tag: 'Tool', operation: teamInvite.id, cli: { path: ['team', 'invite'], positional: ['team'] } },
            { _tag: 'Tool', operation: teamJoin.id, cli: { path: ['team', 'join'], positional: ['url', 'code'] } },
            { _tag: 'Tool', operation: teamList.id, cli: { path: ['team', 'list'] } },
            { _tag: 'Tool', operation: teamLeave.id, cli: { path: ['team', 'leave'], positional: ['team'] } },
            { _tag: 'Tool', operation: teamRemove.id, destructive: true, cli: { path: ['team', 'remove'], positional: ['team', 'member'] } },
            { _tag: 'Tool', operation: teamPromote.id, cli: { path: ['team', 'promote'], positional: ['team', 'member'] } },
            { _tag: 'Tool', operation: teamDemote.id, cli: { path: ['team', 'demote'], positional: ['team', 'member'] } },
            {
              _tag: 'Tool',
              operation: teamResolve.id,
              cli: { path: ['thread-of'], aliases: [['open']], positional: ['ref'] },
            },
            {
              _tag: 'Internal',
              operation: teamPeerJoin.id,
              reason: 'served to peers over the signed federation channel; people join with team.join',
            },
            {
              _tag: 'Internal',
              operation: teamPeerRoster.id,
              reason: 'served to peers over the signed federation channel; members read their team with team.list',
            },
          ],
        }),
      ),
    ]
  }),
})
