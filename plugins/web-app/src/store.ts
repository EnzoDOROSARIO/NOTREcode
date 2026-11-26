import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { WebFailure, WebParticipant, WebSession } from './contracts.ts'

/**
 * Two tables: the login links and the browser sessions they mint. Neither a code nor a session token is stored, only
 * its SHA-256 hex, so a reader of the database cannot sign in. Redeeming a code is one conditional `UPDATE`, which is
 * what makes a code single-use under two browsers racing on the same link.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-web-logins',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE web_logins (
          code_hash TEXT PRIMARY KEY,
          participant TEXT NOT NULL,
          session_days INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          used_at INTEGER
        )`,
      ),
    ),
  },
  {
    id: '002-web-sessions',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE web_sessions (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          participant TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          user_agent TEXT,
          address TEXT
        )`,
      ),
    ),
  },
]

const SessionRow = Schema.Struct({
  id: Schema.String,
  participant: Schema.String,
  created_at: Schema.Int,
  last_seen_at: Schema.NullOr(Schema.Int),
  expires_at: Schema.Int,
  revoked_at: Schema.NullOr(Schema.Int),
  user_agent: Schema.NullOr(Schema.String),
  address: Schema.NullOr(Schema.String),
})
type SessionRow = typeof SessionRow.Type

const LoginRow = Schema.Struct({ participant: Schema.String, session_days: Schema.Int })
type LoginRow = typeof LoginRow.Type

const getSessions = Schema.decodeUnknownEffect(Schema.Array(SessionRow))
const getLogins = Schema.decodeUnknownEffect(Schema.Array(LoginRow))
const decodeParticipant = Schema.decodeUnknownEffect(Schema.fromJsonString(WebParticipant))
const encodeParticipant = Schema.encodeEffect(Schema.fromJsonString(WebParticipant))

const storageFailure = (cause: { readonly message?: string; readonly _tag?: string }) =>
  new WebFailure({
    message: `the web sessions could not be read or written: ${cause.message ?? cause._tag ?? 'unknown error'}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

const corrupt = (cause: { readonly message: string }) =>
  new WebFailure({
    message: `a stored web session is not valid: ${cause.message}`,
    hint: 'The row was edited by hand; revoke the session (`mao web revoke`) and sign in with a fresh link.',
  })

/** How many login rows one mint prunes. Bounded, so the work stays the same however long a server runs. */
const pruneLimit = 500
/** How seldom a session's `last_seen_at` is written: one row write per session per minute, at most. */
export const lastSeenEveryMillis = 60_000

const sessionOf = (row: SessionRow, participant: WebParticipant): WebSession => ({
  id: row.id,
  participant,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  userAgent: row.user_agent,
  address: row.address,
})

export const makeWebStore = (sql: SqlClient.SqlClient) => {
  const sessionColumns = sql.literal('id, participant, created_at, last_seen_at, expires_at, revoked_at, user_agent, address')

  /** The public session of one row; list and revoke both show this shape. */
  const publicSession = (row: SessionRow) =>
    Effect.map(decodeParticipant(row.participant), (participant): WebSession => sessionOf(row, participant)).pipe(Effect.mapError(corrupt))

  const insertLogin = (input: {
    readonly codeHash: string
    readonly participant: WebParticipant
    readonly sessionDays: number
    readonly createdAt: number
    readonly expiresAt: number
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_logins (code_hash, participant, session_days, created_at, expires_at)
        VALUES (${input.codeHash}, ${participant}, ${input.sessionDays}, ${input.createdAt}, ${input.expiresAt})`
    }).pipe(Effect.mapError(storageFailure))

  /** One conditional `UPDATE`: a replayed or expired code changes no row, so two racers cannot both win. */
  const consumeLogin = (input: { readonly codeHash: string; readonly at: number }) =>
    Effect.gen(function* () {
      const rows = yield* getLogins(
        yield* sql`UPDATE web_logins SET used_at = ${input.at}
        WHERE code_hash = ${input.codeHash} AND used_at IS NULL AND expires_at > ${input.at}
        RETURNING participant, session_days`,
      )
      const row = rows[0]
      if (row === undefined) return Option.none<{ readonly participant: WebParticipant; readonly sessionDays: number }>()
      const participant = yield* decodeParticipant(row.participant).pipe(Effect.mapError(corrupt))
      return Option.some({ participant, sessionDays: row.session_days })
    }).pipe(Effect.mapError(storageFailure))

  /** Used and expired links are dead weight; one mint drops the oldest few so the table cannot grow unbounded. */
  const pruneLogins = (at: number) =>
    sql`DELETE FROM web_logins WHERE rowid IN (
      SELECT rowid FROM web_logins WHERE used_at IS NOT NULL OR expires_at <= ${at} LIMIT ${pruneLimit}
    )`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  const insertSession = (input: {
    readonly id: string
    readonly tokenHash: string
    readonly participant: WebParticipant
    readonly createdAt: number
    readonly expiresAt: number
    readonly userAgent: string | null
    readonly address: string | null
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_sessions (id, token_hash, participant, created_at, expires_at, user_agent, address)
        VALUES (${input.id}, ${input.tokenHash}, ${participant}, ${input.createdAt}, ${input.expiresAt}, ${input.userAgent}, ${input.address})`
    }).pipe(Effect.mapError(storageFailure))

  /** The resolver's lookup by token hash; `null` when no row has it. */
  const byTokenHash = (tokenHash: string) =>
    sql`SELECT ${sessionColumns} FROM web_sessions WHERE token_hash = ${tokenHash}`.pipe(
      Effect.flatMap(getSessions),
      Effect.flatMap(rows => (rows[0] === undefined ? Effect.succeed(null) : publicSession(rows[0]))),
      Effect.mapError(storageFailure),
    )

  const list = (input: { readonly includeRevoked?: boolean | undefined; readonly now: number }) =>
    Effect.gen(function* () {
      const filter = sql.and([...(input.includeRevoked === true ? [] : [sql`revoked_at IS NULL`]), sql`expires_at > ${input.now}`])
      const rows = yield* sql`SELECT ${sessionColumns} FROM web_sessions WHERE ${filter} ORDER BY created_at DESC, id DESC`
      const decoded = yield* getSessions(rows)
      return yield* Effect.forEach(decoded, publicSession)
    }).pipe(Effect.mapError(storageFailure))

  const revoke = (input: { readonly id: string; readonly at: number }) =>
    Effect.gen(function* () {
      // Map at the storage call, never over the whole body: the not-found below is a domain answer, not a SQL failure.
      const rows = yield* sql`UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ${input.at}) WHERE id = ${input.id}
        RETURNING ${sessionColumns}`.pipe(Effect.mapError(storageFailure))
      const decoded = yield* getSessions(rows).pipe(Effect.mapError(storageFailure))
      const row = decoded[0]
      if (row === undefined)
        return yield* new WebFailure({
          message: `no browser session ${input.id}`,
          hint: 'List the sessions with `mao web sessions --all` and revoke one of those ids.',
        })
      return yield* publicSession(row)
    })

  /** Writes `last_seen_at` only when it is older than the window, so a chatty page costs one row write a minute. */
  const touchSession = (input: { readonly id: string; readonly at: number; readonly staleBefore: number }) =>
    sql`UPDATE web_sessions SET last_seen_at = ${input.at}
      WHERE id = ${input.id} AND (last_seen_at IS NULL OR last_seen_at <= ${input.staleBefore})`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  return { insertLogin, consumeLogin, pruneLogins, insertSession, byTokenHash, list, revoke, touchSession }
}

export type WebStore = ReturnType<typeof makeWebStore>
