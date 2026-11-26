import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { type TeamMember, type TeamRole, TeamRole as TeamRoleSchema, TeamFailure } from './contracts.ts'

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

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-team',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(tables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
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
  }
}

/** Applies the team plugin's own migrations; used by tests and the plugin alike. */
export const migrateTeam = migrate({ plugin: 'team', migrations })
