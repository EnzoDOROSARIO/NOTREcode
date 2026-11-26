import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import {
  type TeamMember,
  type TeamRole,
  TeamRole as TeamRoleSchema,
  type TeamVisibilityLevel as TeamVisibilityLevelValue,
  TeamVisibilityLevel as TeamVisibilityLevelSchema,
  TeamFailure,
} from './contracts.ts'

/** One team row: the roster metadata, plus the signature over the roster version it names. */
export interface TeamRow {
  readonly team: string
  readonly owner: string
  /** True when this installation created the team: it holds the roster and signs every version. */
  readonly own: boolean
  readonly project: string | null
  readonly name: string
  readonly repoKey: string
  readonly version: number
  readonly signature: string
  readonly issuedAt: number
  readonly createdAt: number
}

/** One visibility row: how much a team may see of one project or one thread on this installation. */
export interface TeamVisibilityRow {
  readonly team: string
  readonly scope: 'project' | 'thread'
  /** The local project path (`project`) or local thread id (`thread`) the row names. */
  readonly key: string
  readonly level: TeamVisibilityLevelValue
  readonly updatedAt: number
}

/** One reconciled grant: the capability a teammate participant holds for one of this installation's threads. */
export interface TeamGrantRow {
  readonly team: string
  /** The owner-keyed thread resource id the capability covers. */
  readonly thread: string
  /** The teammate participant did the capability is signed for. */
  readonly grantee: string
  readonly level: TeamVisibilityLevelValue
  readonly capabilityId: string
  readonly expiresAt: number
  /** The signed invitation JSON, handed to the grantee through `team.peer.feed` so it can accept it. */
  readonly invitation: string
}

/** One comment a teammate left on a thread this installation hosts; never a thread message, so an agent never reads it. */
export interface TeamCommentRow {
  readonly id: string
  /** The owner-keyed thread resource id the comment belongs to. */
  readonly thread: string
  readonly author: string
  readonly text: string
  readonly at: number
}

export interface TeamInviteRow {
  readonly codeHash: string
  readonly team: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly usedAt: number | null
}

const tables = [
  `CREATE TABLE IF NOT EXISTS teams (team TEXT PRIMARY KEY, owner TEXT NOT NULL, own INTEGER NOT NULL, project TEXT, name TEXT NOT NULL,
    repo_key TEXT NOT NULL, version INTEGER NOT NULL, signature TEXT NOT NULL, issued_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS team_members (team TEXT NOT NULL, installation TEXT NOT NULL, url TEXT NOT NULL, participant TEXT NOT NULL,
    name TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (team, installation)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS team_invites (code_hash TEXT PRIMARY KEY, team TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    used_at INTEGER)`,
]

/** The team-space tables: visibility rows, the grants they reconcile into, and the comments teammates left here. */
const teamSpaceTables = [
  `CREATE TABLE IF NOT EXISTS team_visibility (team TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, level TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (team, scope, key)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS team_grants (team TEXT NOT NULL, thread TEXT NOT NULL, grantee TEXT NOT NULL, level TEXT NOT NULL,
    capability_id TEXT NOT NULL, expires_at INTEGER NOT NULL, invitation TEXT NOT NULL, PRIMARY KEY (team, thread, grantee)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS team_comments (id TEXT PRIMARY KEY, thread TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)`,
]

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-team',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(tables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
  {
    id: '002-team-space',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(teamSpaceTables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
]

const TeamRowSchema = Schema.Struct({
  team: Schema.String,
  owner: Schema.String,
  own: Schema.Number,
  project: Schema.NullOr(Schema.String),
  name: Schema.String,
  repo_key: Schema.String,
  version: Schema.Number,
  signature: Schema.String,
  issued_at: Schema.Number,
  created_at: Schema.Number,
})

const MemberRowSchema = Schema.Struct({
  installation: Schema.String,
  url: Schema.String,
  participant: Schema.String,
  name: Schema.String,
  role: Schema.String,
  joined_at: Schema.Number,
})

const VisibilityRowSchema = Schema.Struct({
  team: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  level: Schema.String,
  updated_at: Schema.Number,
})

const GrantRowSchema = Schema.Struct({
  team: Schema.String,
  thread: Schema.String,
  grantee: Schema.String,
  level: Schema.String,
  capability_id: Schema.String,
  expires_at: Schema.Number,
  invitation: Schema.String,
})

const CommentRowSchema = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  author: Schema.String,
  text: Schema.String,
  at: Schema.Number,
})

const InviteRowSchema = Schema.Struct({
  code_hash: Schema.String,
  team: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.Number,
  used_at: Schema.NullOr(Schema.Number),
})

const failure = (what: string) => (error: SqlError) =>
  new TeamFailure({
    reason: 'storage',
    message: `the team roster could not ${what}: ${error.message}`,
    hint: 'Check that the maocode data directory is writable and the SQLite file is intact, then retry; nothing was half-written.',
  })

const decodeFailure = (what: string) => (error: Schema.SchemaError) =>
  new TeamFailure({
    reason: 'storage',
    message: `${what} is unreadable: ${error.message}`,
    hint: 'The team rows were written by a newer version, or the database is damaged; update maocode, or remove the team tables to start empty.',
  })

const toRow = (row: typeof TeamRowSchema.Type): TeamRow => ({
  team: row.team,
  owner: row.owner,
  own: row.own === 1,
  project: row.project,
  name: row.name,
  repoKey: row.repo_key,
  version: row.version,
  signature: row.signature,
  issuedAt: row.issued_at,
  createdAt: row.created_at,
})

const toVisibility = (row: typeof VisibilityRowSchema.Type): Effect.Effect<TeamVisibilityRow, TeamFailure> =>
  Effect.map(Schema.decodeUnknownEffect(TeamVisibilityLevelSchema)(row.level).pipe(Effect.mapError(decodeFailure('a visibility level'))), level => ({
    team: row.team,
    scope: row.scope === 'project' ? ('project' as const) : ('thread' as const),
    key: row.key,
    level,
    updatedAt: row.updated_at,
  }))

const toGrant = (row: typeof GrantRowSchema.Type): Effect.Effect<TeamGrantRow, TeamFailure> =>
  Effect.map(Schema.decodeUnknownEffect(TeamVisibilityLevelSchema)(row.level).pipe(Effect.mapError(decodeFailure('a grant level'))), level => ({
    team: row.team,
    thread: row.thread,
    grantee: row.grantee,
    level,
    capabilityId: row.capability_id,
    expiresAt: row.expires_at,
    invitation: row.invitation,
  }))

const toComment = (row: typeof CommentRowSchema.Type): TeamCommentRow => ({
  id: row.id,
  thread: row.thread,
  author: row.author,
  text: row.text,
  at: row.at,
})

const toMember = (row: typeof MemberRowSchema.Type): Effect.Effect<TeamMember, TeamFailure> =>
  Effect.map(Schema.decodeUnknownEffect(TeamRoleSchema)(row.role).pipe(Effect.mapError(decodeFailure('a member role'))), (role: TeamRole) => ({
    installation: row.installation,
    url: row.url,
    participant: row.participant,
    name: row.name,
    role,
    joinedAt: row.joined_at,
  }))

/** The team roster on one installation: the teams it owns and the ones it joined, plus the invite codes it minted. */
export const makeTeamStore = (options: { readonly sql: SqlClient.SqlClient }) => {
  const sql = options.sql
  return {
    teams: () =>
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT team, owner, own, project, name, repo_key, version, signature, issued_at, created_at FROM teams ORDER BY created_at, team`.pipe(
            Effect.mapError(failure('be listed')),
          )
        return yield* Effect.forEach(rows, row =>
          Effect.map(Schema.decodeUnknownEffect(TeamRowSchema)(row).pipe(Effect.mapError(decodeFailure('a team row'))), toRow),
        )
      }),
    team: (team: string) =>
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT team, owner, own, project, name, repo_key, version, signature, issued_at, created_at FROM teams WHERE team = ${team}`.pipe(
            Effect.mapError(failure('be read')),
          )
        const row = rows[0]
        if (row === undefined) return Option.none<TeamRow>()
        return Option.some(toRow(yield* Schema.decodeUnknownEffect(TeamRowSchema)(row).pipe(Effect.mapError(decodeFailure('a team row')))))
      }),
    members: (team: string) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT installation, url, participant, name, role, joined_at FROM team_members WHERE team = ${team}
          ORDER BY joined_at, installation`.pipe(Effect.mapError(failure('be read')))
        return yield* Effect.forEach(rows, row =>
          Effect.flatMap(Schema.decodeUnknownEffect(MemberRowSchema)(row).pipe(Effect.mapError(decodeFailure('a member row'))), toMember),
        )
      }),
    /** Writes one roster version and its members in one transaction: a reader never sees a version with the wrong members. */
    saveRoster: (options: { readonly row: TeamRow; readonly members: ReadonlyArray<TeamMember> }) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO teams (team, owner, own, project, name, repo_key, version, signature, issued_at, created_at)
              VALUES (${options.row.team}, ${options.row.owner}, ${options.row.own ? 1 : 0}, ${options.row.project}, ${options.row.name},
                ${options.row.repoKey}, ${options.row.version}, ${options.row.signature}, ${options.row.issuedAt}, ${options.row.createdAt})
              ON CONFLICT(team) DO UPDATE SET name = excluded.name, repo_key = excluded.repo_key, version = excluded.version,
                signature = excluded.signature, issued_at = excluded.issued_at`
            yield* sql`DELETE FROM team_members WHERE team = ${options.row.team}`
            yield* Effect.forEach(
              options.members,
              member =>
                sql`INSERT INTO team_members (team, installation, url, participant, name, role, joined_at)
                  VALUES (${options.row.team}, ${member.installation}, ${member.url}, ${member.participant}, ${member.name}, ${member.role}, ${member.joinedAt})`,
              { discard: true, concurrency: 1 },
            )
          }),
        )
        .pipe(Effect.mapError(failure('be saved')), Effect.asVoid),
    /** Forgetting a team drops its roster and its unused invite codes with it. */
    deleteTeam: (team: string) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM team_invites WHERE team = ${team}`
            yield* sql`DELETE FROM team_members WHERE team = ${team}`
            yield* sql`DELETE FROM teams WHERE team = ${team}`
          }),
        )
        .pipe(Effect.mapError(failure('be removed')), Effect.asVoid),
    putInvite: (invite: TeamInviteRow) =>
      sql`INSERT OR REPLACE INTO team_invites (code_hash, team, created_at, expires_at, used_at)
        VALUES (${invite.codeHash}, ${invite.team}, ${invite.createdAt}, ${invite.expiresAt}, ${invite.usedAt})`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('mint an invite')),
      ),
    invite: (codeHash: string) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT code_hash, team, created_at, expires_at, used_at FROM team_invites WHERE code_hash = ${codeHash}`.pipe(
          Effect.mapError(failure('be read')),
        )
        const row = rows[0]
        if (row === undefined) return Option.none<TeamInviteRow>()
        const decoded = yield* Schema.decodeUnknownEffect(InviteRowSchema)(row).pipe(Effect.mapError(decodeFailure('an invite row')))
        return Option.some<TeamInviteRow>({
          codeHash: decoded.code_hash,
          team: decoded.team,
          createdAt: decoded.created_at,
          expiresAt: decoded.expires_at,
          usedAt: decoded.used_at,
        })
      }),
    /** Claims a code for one join: false when another join already used it. */
    useInvite: (options: { readonly codeHash: string; readonly at: number }) =>
      Effect.map(
        sql`UPDATE team_invites SET used_at = ${options.at} WHERE code_hash = ${options.codeHash} AND used_at IS NULL RETURNING code_hash`.pipe(
          Effect.mapError(failure('be claimed')),
        ),
        rows => rows.length === 1,
      ),
    /** Drops codes past their expiry, so a long-lived installation does not keep dead ones. */
    pruneInvites: (at: number) => sql`DELETE FROM team_invites WHERE expires_at <= ${at}`.pipe(Effect.mapError(failure('prune invites')), Effect.asVoid),

    visibility: (team: string) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT team, scope, key, level, updated_at FROM team_visibility WHERE team = ${team} ORDER BY scope, key`.pipe(
          Effect.mapError(failure('be read')),
        )
        return yield* Effect.forEach(rows, row =>
          Effect.flatMap(Schema.decodeUnknownEffect(VisibilityRowSchema)(row).pipe(Effect.mapError(decodeFailure('a visibility row'))), toVisibility),
        )
      }),
    setVisibility: (row: TeamVisibilityRow) =>
      sql`INSERT INTO team_visibility (team, scope, key, level, updated_at) VALUES (${row.team}, ${row.scope}, ${row.key}, ${row.level}, ${row.updatedAt})
        ON CONFLICT(team, scope, key) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('save a visibility row')),
      ),
    /** The local project path a joined team adopted, so its own threads become visible without re-joining. */
    setProject: (options: { readonly team: string; readonly project: string }) =>
      sql`UPDATE teams SET project = ${options.project} WHERE team = ${options.team}`.pipe(Effect.asVoid, Effect.mapError(failure('record a project'))),

    /** Every grant this installation issued, across teams: the reconciliation compares them with what visibility wants now. */
    grants: () =>
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT team, thread, grantee, level, capability_id, expires_at, invitation FROM team_grants ORDER BY team, thread, grantee`.pipe(
            Effect.mapError(failure('be read')),
          )
        return yield* Effect.forEach(rows, row =>
          Effect.flatMap(Schema.decodeUnknownEffect(GrantRowSchema)(row).pipe(Effect.mapError(decodeFailure('a grant row'))), toGrant),
        )
      }),
    putGrant: (row: TeamGrantRow) =>
      sql`INSERT OR REPLACE INTO team_grants (team, thread, grantee, level, capability_id, expires_at, invitation)
        VALUES (${row.team}, ${row.thread}, ${row.grantee}, ${row.level}, ${row.capabilityId}, ${row.expiresAt}, ${row.invitation})`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('save a grant')),
      ),
    dropGrant: (options: { readonly team: string; readonly thread: string; readonly grantee: string }) =>
      sql`DELETE FROM team_grants WHERE team = ${options.team} AND thread = ${options.thread} AND grantee = ${options.grantee}`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('drop a grant')),
      ),
    dropGrantsOfTeam: (team: string) =>
      sql`DELETE FROM team_grants WHERE team = ${team}`.pipe(Effect.asVoid, Effect.mapError(failure('drop the grants of a team'))),

    /** Comments, oldest first: stored here and never turned into thread messages, so no agent reads them. */
    comments: (thread: string) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT id, thread, author, text, at FROM team_comments WHERE thread = ${thread} ORDER BY at, id`.pipe(
          Effect.mapError(failure('be read')),
        )
        return yield* Effect.forEach(rows, row =>
          Effect.map(Schema.decodeUnknownEffect(CommentRowSchema)(row).pipe(Effect.mapError(decodeFailure('a comment row'))), toComment),
        )
      }),
    putComment: (row: TeamCommentRow) =>
      sql`INSERT INTO team_comments (id, thread, author, text, at) VALUES (${row.id}, ${row.thread}, ${row.author}, ${row.text}, ${row.at})`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('save a comment')),
      ),
  }
}

/** Applies the team plugin's own migrations; used by tests and the plugin alike. */
export const migrateTeam = migrate({ plugin: 'team', migrations })
