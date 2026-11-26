import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { WebFailure, WebGuestSession, WebParticipant, WebSession } from './contracts.ts'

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
  {
    id: '003-web-guests',
    // An invitation's link mints numbered guests (`guest:<inviteId>:<n>`), up to `max_uses` and for a bounded TTL; its
    // sessions carry the ceiling name the credential must resolve to, so a guest never widens past `@guest`.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`ALTER TABLE web_logins ADD COLUMN participant_prefix TEXT`,
          sql`ALTER TABLE web_logins ADD COLUMN ceiling TEXT`,
          sql`ALTER TABLE web_logins ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1`,
          sql`ALTER TABLE web_logins ADD COLUMN uses INTEGER NOT NULL DEFAULT 0`,
          sql`ALTER TABLE web_logins ADD COLUMN revoked_at INTEGER`,
          sql`ALTER TABLE web_sessions ADD COLUMN ceiling TEXT`,
        ]),
      ),
    ),
  },
]

const SessionRow = Schema.Struct({
  id: Schema.String,
  participant: Schema.String,
  ceiling: Schema.NullOr(Schema.String),
  created_at: Schema.Int,
  last_seen_at: Schema.NullOr(Schema.Int),
  expires_at: Schema.Int,
  revoked_at: Schema.NullOr(Schema.Int),
  user_agent: Schema.NullOr(Schema.String),
  address: Schema.NullOr(Schema.String),
})
type SessionRow = typeof SessionRow.Type

/** A session as the resolver needs it: the public fields plus the ceiling name its credential carries, if any. */
export type LiveSession = WebSession & { readonly ceiling: string | null }

const LoginRow = Schema.Struct({
  participant: Schema.String,
  session_days: Schema.Int,
  participant_prefix: Schema.NullOr(Schema.String),
  ceiling: Schema.NullOr(Schema.String),
  uses: Schema.Int,
})
type LoginRow = typeof LoginRow.Type

const GuestSessionRow = Schema.Struct({
  participant: Schema.String,
  created_at: Schema.Int,
  last_seen_at: Schema.NullOr(Schema.Int),
  revoked_at: Schema.NullOr(Schema.Int),
})
type GuestSessionRow = typeof GuestSessionRow.Type

const getSessions = Schema.decodeUnknownEffect(Schema.Array(SessionRow))
const getLogins = Schema.decodeUnknownEffect(Schema.Array(LoginRow))
const getGuestSessions = Schema.decodeUnknownEffect(Schema.Array(GuestSessionRow))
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

const sessionOf = (row: SessionRow, participant: WebParticipant): LiveSession => ({
  id: row.id,
  participant,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  userAgent: row.user_agent,
  address: row.address,
  ceiling: row.ceiling,
})

export const makeWebStore = (sql: SqlClient.SqlClient) => {
  const sessionColumns = sql.literal('id, participant, ceiling, created_at, last_seen_at, expires_at, revoked_at, user_agent, address')

  /** The public session of one row (never its ceiling name); list and revoke both show this shape. */
  const publicSession = (row: SessionRow) =>
    Effect.map(decodeParticipant(row.participant), (participant): WebSession => {
      const { ceiling: _ceiling, ...shown } = sessionOf(row, participant)
      return shown
    }).pipe(Effect.mapError(corrupt))

  /** The same row as the resolver needs it, ceiling name included. */
  const liveSessionOf = (row: SessionRow) =>
    Effect.map(decodeParticipant(row.participant), (participant): LiveSession => sessionOf(row, participant)).pipe(Effect.mapError(corrupt))

  const insertLogin = (input: {
    readonly codeHash: string
    readonly participant: WebParticipant
    readonly sessionDays: number
    readonly createdAt: number
    readonly expiresAt: number
    /** `guest:<inviteId>` on an invitation's link: each redemption then takes the next numbered guest. */
    readonly participantPrefix: string | null
    /** The ceiling the sessions minted by this code carry, like `@guest`. */
    readonly ceiling: string | null
    readonly maxUses: number
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_logins (code_hash, participant, session_days, created_at, expires_at, participant_prefix, ceiling, max_uses)
        VALUES (${input.codeHash}, ${participant}, ${input.sessionDays}, ${input.createdAt}, ${input.expiresAt}, ${input.participantPrefix}, ${input.ceiling}, ${input.maxUses})`
    }).pipe(Effect.mapError(storageFailure))

  /**
   * One conditional `UPDATE`: a replayed, revoked or expired code changes no row, so two racers cannot both win and a
   * link never outlives `max_uses`. A prefixed login signs in the use number it just claimed (`guest:<inviteId>:<n>`).
   */
  const consumeLogin = (input: { readonly codeHash: string; readonly at: number }) =>
    Effect.gen(function* () {
      const rows = yield* getLogins(
        yield* sql`UPDATE web_logins
        SET uses = uses + 1, used_at = CASE WHEN uses + 1 >= max_uses THEN ${input.at} END
        WHERE code_hash = ${input.codeHash} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.at}
        RETURNING participant, session_days, participant_prefix, ceiling, uses`,
      )
      const row = rows[0]
      if (row === undefined) return Option.none<{ readonly participant: WebParticipant; readonly sessionDays: number; readonly ceiling: string | null }>()
      const participant =
        row.participant_prefix === null
          ? yield* decodeParticipant(row.participant).pipe(Effect.mapError(corrupt))
          : { id: `${row.participant_prefix}:${String(row.uses)}`, kind: 'human' as const }
      return Option.some({ participant, sessionDays: row.session_days, ceiling: row.ceiling })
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
    /** The ceiling name the credential carries, when its login named one. */
    readonly ceiling: string | null
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_sessions (id, token_hash, participant, ceiling, created_at, expires_at, user_agent, address)
        VALUES (${input.id}, ${input.tokenHash}, ${participant}, ${input.ceiling}, ${input.createdAt}, ${input.expiresAt}, ${input.userAgent}, ${input.address})`
    }).pipe(Effect.mapError(storageFailure))

  /** The resolver's lookup by token hash; `null` when no row has it. Carries the ceiling name the credential must resolve. */
  const byTokenHash = (tokenHash: string): Effect.Effect<LiveSession | null, WebFailure> =>
    sql`SELECT ${sessionColumns} FROM web_sessions WHERE token_hash = ${tokenHash}`.pipe(
      Effect.flatMap(getSessions),
      Effect.flatMap(rows => (rows[0] === undefined ? Effect.succeed(null) : liveSessionOf(rows[0]))),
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

  /**
   * The sessions one invitation minted, matched on the participant id's `guest:<prefix>:` boundary. Never a `LIKE`:
   * `_` is a wildcard there, and `guest:inv_a` must not answer for `guest:inv_ab`.
   */
  const guestSessions = (prefix: string) =>
    sql`SELECT participant, created_at, last_seen_at, revoked_at FROM web_sessions
      WHERE substr(json_extract(participant, '$.id'), 1, length(${prefix}) + 1) = ${`${prefix}:`}
      ORDER BY created_at, rowid LIMIT 500`.pipe(
      Effect.flatMap(getGuestSessions),
      Effect.flatMap(rows =>
        Effect.forEach(rows, row =>
          Effect.map(decodeParticipant(row.participant).pipe(Effect.mapError(corrupt)), (participant): WebGuestSession => ({
            participant,
            createdAt: row.created_at,
            lastSeenAt: row.last_seen_at,
            revokedAt: row.revoked_at,
          })),
        ),
      ),
      Effect.mapError(storageFailure),
    )

  /** Ends one invitation's sessions and its unused codes; the same boundary rule keeps the answer to that invitation. */
  const revokeGuests = (input: { readonly prefix: string; readonly at: number }) =>
    Effect.gen(function* () {
      const logins = yield* sql`UPDATE web_logins SET revoked_at = COALESCE(revoked_at, ${input.at})
        WHERE participant_prefix = ${input.prefix} AND revoked_at IS NULL RETURNING code_hash`.pipe(Effect.mapError(storageFailure))
      const sessions = yield* sql`UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ${input.at})
        WHERE substr(json_extract(participant, '$.id'), 1, length(${input.prefix}) + 1) = ${`${input.prefix}:`}
          AND revoked_at IS NULL
        RETURNING id`.pipe(Effect.mapError(storageFailure))
      return { logins: logins.length, sessions: sessions.length }
    })

  return {
    insertLogin,
    consumeLogin,
    pruneLogins,
    insertSession,
    byTokenHash,
    list,
    revoke,
    touchSession,
    guestSessions,
    revokeGuests,
  }
}

export type WebStore = ReturnType<typeof makeWebStore>
