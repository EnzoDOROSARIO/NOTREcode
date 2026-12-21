import type { Migration } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type AccessRequest, WebFailure, WebGuestSession, WebParticipant, WebSession } from './contracts.ts'

/**
 * The ledger key these tables were created under while sign-in lived in web-app: an installation that already has them
 * must not run their `CREATE TABLE` again, so the key outlives the move.
 */
export const migrationLedger = 'web-app'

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
  {
    id: '004-web-access-requests',
    // A browser asks the owner to sign it in (VISION §5.14): the browser holds the request id, the store only its hash; the
    // owner sees the match code, never the request id, and one approved request yields one session.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE web_access_requests (
            id TEXT PRIMARY KEY,
            request_hash TEXT NOT NULL UNIQUE,
            name TEXT,
            user_agent TEXT,
            address TEXT NOT NULL,
            host TEXT NOT NULL,
            match_code TEXT NOT NULL,
            status TEXT NOT NULL,
            participant TEXT,
            session_days INTEGER,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            decided_at INTEGER,
            claimed_at INTEGER
          )`,
          sql`CREATE INDEX web_access_requests_pending ON web_access_requests (status, expires_at)`,
          sql`CREATE INDEX web_access_requests_address ON web_access_requests (address, status, expires_at)`,
        ]),
      ),
    ),
  },
  {
    id: '005-web-devices',
    // A paired device (Pair a phone) carries its lifetime in days instead of a fixed end: each use slides `expires_at`
    // to that many days past the use, and the idle window of hours does not apply. Null keeps a browser session.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(Effect.all([sql`ALTER TABLE web_logins ADD COLUMN device_days INTEGER`, sql`ALTER TABLE web_sessions ADD COLUMN device_days INTEGER`])),
    ),
  },
  {
    id: '006-web-paired-by',
    // The paired device whose session minted this link, and the sign-in it became: one device across origins, ended by one revoke.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(Effect.all([sql`ALTER TABLE web_logins ADD COLUMN paired_by TEXT`, sql`ALTER TABLE web_sessions ADD COLUMN paired_by TEXT`])),
    ),
  },
  {
    id: '007-web-host',
    // The `Host` a link was minted for and a session was signed in on: a token presented on another origin is refused, and
    // a code redeemed on another one is not a code at all. Null on older rows, which stay unbound.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(Effect.all([sql`ALTER TABLE web_logins ADD COLUMN host TEXT`, sql`ALTER TABLE web_sessions ADD COLUMN host TEXT`])),
    ),
  },
  {
    id: '008-web-passkeys',
    // A paired phone's passkey: only its public key, tied to the session that saved it, so a revoke of that device ends
    // it too. A challenge is stored as its hash, answers once, and names the session (saving) or nobody (recovering).
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE web_passkeys (
            credential_id TEXT PRIMARY KEY,
            user_handle TEXT NOT NULL UNIQUE,
            session_id TEXT NOT NULL,
            rp_id TEXT NOT NULL,
            public_key TEXT NOT NULL,
            counter INTEGER NOT NULL,
            backup_eligible INTEGER NOT NULL,
            backed_up INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            last_used_at INTEGER,
            revoked_at INTEGER
          )`,
          sql`CREATE INDEX web_passkeys_session ON web_passkeys (session_id)`,
          sql`CREATE TABLE web_passkey_challenges (
            challenge_hash TEXT PRIMARY KEY,
            session_id TEXT,
            user_handle TEXT,
            host TEXT NOT NULL,
            address TEXT,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER
          )`,
          sql`CREATE INDEX web_passkey_challenges_address ON web_passkey_challenges (address, expires_at)`,
        ]),
      ),
    ),
  },
]

const PasskeyRow = Schema.Struct({
  credential_id: Schema.String,
  user_handle: Schema.String,
  session_id: Schema.String,
  rp_id: Schema.String,
  public_key: Schema.String,
  counter: Schema.Int,
  /** A synced passkey (iCloud Keychain, Google Password Manager): it is copied to the person's other devices. */
  backup_eligible: Schema.Int,
  backed_up: Schema.Int,
  created_at: Schema.Int,
  last_used_at: Schema.NullOr(Schema.Int),
})
export type PasskeyRow = typeof PasskeyRow.Type
const getPasskeys = Schema.decodeUnknownEffect(Schema.Array(PasskeyRow))
const getConsumed = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ user_handle: Schema.NullOr(Schema.String) })))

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
  device_days: Schema.NullOr(Schema.Int),
  host: Schema.NullOr(Schema.String),
})
type SessionRow = typeof SessionRow.Type

/**
 * A session as the resolver needs it: the public fields plus the ceiling name its credential carries, if any, and the
 * `Host` it was signed in on (null on a row older than that column).
 */
export type LiveSession = WebSession & { readonly ceiling: string | null; readonly host: string | null }

const LoginRow = Schema.Struct({
  device_days: Schema.NullOr(Schema.Int),
  paired_by: Schema.NullOr(Schema.String),
  participant: Schema.String,
  session_days: Schema.Int,
  participant_prefix: Schema.NullOr(Schema.String),
  ceiling: Schema.NullOr(Schema.String),
  uses: Schema.Int,
  host: Schema.NullOr(Schema.String),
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

const AccessRequestRow = Schema.Struct({
  id: Schema.String,
  request_hash: Schema.String,
  name: Schema.NullOr(Schema.String),
  user_agent: Schema.NullOr(Schema.String),
  address: Schema.String,
  host: Schema.String,
  match_code: Schema.String,
  status: Schema.String,
  participant: Schema.NullOr(Schema.String),
  session_days: Schema.NullOr(Schema.Int),
  created_at: Schema.Int,
  expires_at: Schema.Int,
  decided_at: Schema.NullOr(Schema.Int),
  claimed_at: Schema.NullOr(Schema.Int),
})
type AccessRequestRow = typeof AccessRequestRow.Type

const getAccessRequests = Schema.decodeUnknownEffect(Schema.Array(AccessRequestRow))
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
    hint: 'The row was edited by hand; revoke the session (`notre web revoke`) and sign in with a fresh link.',
  })

/** How many login rows one mint prunes. Bounded, so the work stays the same however long a server runs. */
const pruneLimit = 500
/** How seldom a session's `last_seen_at` is written: one row write per session per minute, at most. */
export const lastSeenEveryMillis = 60_000
const hourMillis = 60 * 60 * 1000
const dayMillis = 24 * hourMillis

/**
 * When one session goes idle: its last authenticated call (or its creation, while it was never used) plus the configured
 * window.
 */
export const idleAtOf = (session: { readonly createdAt: number; readonly lastSeenAt: number | null }, hours: number): number =>
  (session.lastSeenAt ?? session.createdAt) + hours * hourMillis

/**
 * A paired device ends `deviceDays` past its last use under today's setting too: its row slid its end under the setting
 * it was paired with, and lowering the setting must shorten the phones already paired, not only the next ones.
 */
const sessionOf = (row: SessionRow, participant: WebParticipant, deviceDays: number): LiveSession => ({
  id: row.id,
  participant,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  expiresAt: row.device_days === null ? row.expires_at : Math.min(row.expires_at, (row.last_seen_at ?? row.created_at) + deviceDays * dayMillis),
  revokedAt: row.revoked_at,
  userAgent: row.user_agent,
  address: row.address,
  paired: row.device_days !== null,
  ceiling: row.ceiling,
  host: row.host,
})

export const makeWebStore = (sql: SqlClient.SqlClient, lifetimes: { readonly idleHours: number; readonly deviceDays: number }) => {
  const sessionColumns = sql.literal('id, participant, ceiling, created_at, last_seen_at, expires_at, revoked_at, user_agent, address, device_days, host')

  /**
   * The public session of one row (never its ceiling name); `idleAt` is the moment it goes idle unless used again.
   */
  const publicSession = (row: SessionRow) =>
    Effect.map(decodeParticipant(row.participant), (participant): WebSession => {
      const { ceiling: _ceiling, host: _host, ...shown } = sessionOf(row, participant, lifetimes.deviceDays)
      return shown.paired ? shown : { ...shown, idleAt: idleAtOf(shown, lifetimes.idleHours) }
    }).pipe(Effect.mapError(corrupt))

  /** The same row as the resolver needs it, ceiling name included. */
  const liveSessionOf = (row: SessionRow) =>
    Effect.map(decodeParticipant(row.participant), (participant): LiveSession => sessionOf(row, participant, lifetimes.deviceDays)).pipe(
      Effect.mapError(corrupt),
    )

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
    /** Set when the code pairs a device: the days it lives past each use. */
    readonly deviceDays: number | null
    /** The browser session that minted it; kept only when that session is itself a paired device. */
    readonly mintedBy: string | null
    /** The `Host` of the origin the link opens; a redeem on another `Host` matches no code. */
    readonly host: string
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_logins (code_hash, participant, session_days, created_at, expires_at, participant_prefix, ceiling, max_uses, device_days, paired_by, host)
        VALUES (${input.codeHash}, ${participant}, ${input.sessionDays}, ${input.createdAt}, ${input.expiresAt}, ${input.participantPrefix}, ${input.ceiling}, ${input.maxUses}, ${input.deviceDays},
          (SELECT id FROM web_sessions WHERE id = ${input.mintedBy} AND device_days IS NOT NULL AND revoked_at IS NULL), ${input.host})`
    }).pipe(Effect.mapError(storageFailure))

  /**
   * One conditional `UPDATE`: a replayed, revoked or expired code changes no row, so two racers cannot both win and a
   * link never outlives `max_uses`. A prefixed login signs in the use number it just claimed (`guest:<inviteId>:<n>`).
   * Presented on a `Host` other than the one it was minted for, a code matches nothing and stays unspent: a page that
   * rebinds its own name to this server cannot redeem, nor burn, a link meant for the server's real origin.
   */
  const consumeLogin = (input: { readonly codeHash: string; readonly at: number; readonly host: string | undefined }) =>
    Effect.gen(function* () {
      const onHost = input.host === undefined ? sql`1 = 1` : sql`(host IS NULL OR host = ${input.host})`
      const rows = yield* getLogins(
        yield* sql`UPDATE web_logins
        SET uses = uses + 1, used_at = CASE WHEN uses + 1 >= max_uses THEN ${input.at} END
        WHERE code_hash = ${input.codeHash} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.at} AND ${onHost}
        RETURNING participant, session_days, participant_prefix, ceiling, uses, device_days, paired_by, host`,
      )
      const row = rows[0]
      if (row === undefined)
        return Option.none<{
          readonly participant: WebParticipant
          readonly sessionDays: number
          readonly ceiling: string | null
          readonly deviceDays: number | null
          readonly pairedBy: string | null
          readonly host: string | null
        }>()
      const participant =
        row.participant_prefix === null
          ? yield* decodeParticipant(row.participant).pipe(Effect.mapError(corrupt))
          : { id: `${row.participant_prefix}:${String(row.uses)}`, kind: 'human' as const }

      return Option.some({
        participant,
        sessionDays: row.session_days,
        ceiling: row.ceiling,
        deviceDays: row.device_days,
        pairedBy: row.paired_by,
        host: row.host,
      })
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
    /** A paired device's lifetime past each use; null for a browser session. */
    readonly deviceDays: number | null
    /** The paired device this sign-in carries to another origin: a revoke of either ends both. */
    readonly pairedBy: string | null
    /** The `Host` it was signed in on; the resolver refuses its token anywhere else. */
    readonly host: string | null
  }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      yield* sql`INSERT INTO web_sessions (id, token_hash, participant, ceiling, created_at, expires_at, user_agent, address, device_days, paired_by, host)
        VALUES (${input.id}, ${input.tokenHash}, ${participant}, ${input.ceiling}, ${input.createdAt}, ${input.expiresAt}, ${input.userAgent}, ${input.address}, ${input.deviceDays}, ${input.pairedBy}, ${input.host})`
    }).pipe(Effect.mapError(storageFailure))

  /**
   * A paired device keeps one sign-in per origin: carrying it to an origin again ends the earlier carry there, with
   * whatever that one carried on, so repeated taps do not pile up live tokens.
   */
  const replaceCarried = (input: { readonly id: string; readonly pairedBy: string; readonly host: string; readonly at: number }) =>
    sql`WITH RECURSIVE down(id) AS (
        SELECT id FROM web_sessions WHERE paired_by = ${input.pairedBy} AND host = ${input.host} AND id != ${input.id}
        UNION SELECT s.id FROM web_sessions s JOIN down ON s.paired_by = down.id
      ) UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ${input.at}) WHERE id IN (SELECT id FROM down)`.pipe(
      Effect.asVoid,
      Effect.mapError(storageFailure),
    )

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
      return yield* Effect.forEach(decoded, row =>
        Effect.gen(function* () {
          const shown = yield* publicSession(row)
          if (!shown.paired) return shown
          const saved = yield* devicePasskeys(row.id)
          const newest = saved.toSorted((left, right) => right.created_at - left.created_at)[0]
          if (newest === undefined) return shown
          const recoveries = saved.flatMap(passkey => (passkey.last_used_at === null ? [] : [passkey.last_used_at]))
          const lastRecoveredAt = recoveries.length === 0 ? null : Math.max(...recoveries)

          return { ...shown, passkey: { savedAt: newest.created_at, lastRecoveredAt, synced: newest.backup_eligible === 1 } }
        }),
      )
    }).pipe(Effect.mapError(storageFailure))

  const revoke = (input: { readonly id: string; readonly at: number }) =>
    Effect.gen(function* () {
      // One device across origins is one tree of `paired_by` links: walk up to its first pairing, then end everything below it,
      // with the links its sessions minted and nobody redeemed yet.
      const device = sql`WITH RECURSIVE up(id, paired_by) AS (
          SELECT id, paired_by FROM web_sessions WHERE id = ${input.id}
          UNION SELECT s.id, s.paired_by FROM web_sessions s JOIN up ON s.id = up.paired_by
        ), down(id) AS (
          SELECT id FROM up UNION SELECT s.id FROM web_sessions s JOIN down ON s.paired_by = down.id
        )`
      // Map at the storage call, never over the whole body: the not-found below is a domain answer, not a SQL failure.
      const rows = yield* sql`${device} UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ${input.at}) WHERE id IN (SELECT id FROM down)
        RETURNING ${sessionColumns}`.pipe(Effect.mapError(storageFailure))
      yield* sql`${device} UPDATE web_logins SET revoked_at = COALESCE(revoked_at, ${input.at}) WHERE paired_by IN (SELECT id FROM down)`.pipe(
        Effect.mapError(storageFailure),
      )
      const decoded = yield* getSessions(rows).pipe(Effect.mapError(storageFailure))
      const row = decoded.find(entry => entry.id === input.id)
      if (row === undefined)
        return yield* new WebFailure({
          message: `no browser session ${input.id}`,
          hint: 'List the sessions with `notre web sessions --all` and revoke one of those ids.',
        })
      return yield* publicSession(row)
    })

  /**
   * Writes `last_seen_at` only when it is older than the window, so a chatty page costs one row write a minute; the same
   * write slides a paired device's end to `device_days` past this use, never backwards, and never past today's `deviceDays`.
   */
  const touchSession = (input: { readonly id: string; readonly at: number; readonly staleBefore: number }) =>
    sql`UPDATE web_sessions SET last_seen_at = ${input.at},
        expires_at = CASE WHEN device_days IS NULL THEN expires_at
          ELSE MIN(MAX(expires_at, ${input.at} + device_days * ${dayMillis}), ${input.at} + ${lifetimes.deviceDays * dayMillis}) END
      WHERE id = ${input.id} AND (last_seen_at IS NULL OR last_seen_at <= ${input.staleBefore})`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  /** One session by id, revoked or expired included: the extension reads its creation and expiry before deciding. */
  const findSession = (id: string): Effect.Effect<LiveSession | null, WebFailure> =>
    sql`SELECT ${sessionColumns} FROM web_sessions WHERE id = ${id}`.pipe(
      Effect.flatMap(getSessions),
      Effect.flatMap(rows => (rows[0] === undefined ? Effect.succeed(null) : liveSessionOf(rows[0]))),
      Effect.mapError(storageFailure),
    )

  /**
   * The extension itself, as one conditional `UPDATE`: a revoked or expired session matches no row, so nothing moves
   * its expiry back to life. `None` is that refusal, and the plugin names the recovery.
   */
  const extendSession = (input: {
    readonly id: string
    readonly expiresAt: number
    readonly at: number
  }): Effect.Effect<Option.Option<WebSession>, WebFailure> =>
    Effect.gen(function* () {
      const rows = yield* sql`UPDATE web_sessions SET expires_at = ${input.expiresAt}
        WHERE id = ${input.id} AND revoked_at IS NULL AND expires_at > ${input.at}
        RETURNING ${sessionColumns}`.pipe(Effect.mapError(storageFailure))
      const decoded = yield* getSessions(rows).pipe(Effect.mapError(storageFailure))

      const row = decoded[0]
      return row === undefined ? Option.none<WebSession>() : Option.some(yield* publicSession(row))
    })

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

  /** One person's sessions, unused links and passkeys, ended in one transaction; a person with nothing left changes no row. */
  const revokeParticipant = (input: { readonly participant: string; readonly at: number }) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const theirs = sql`SELECT id FROM web_sessions WHERE json_extract(participant, '$.id') = ${input.participant}`
          const passkeys = yield* sql`UPDATE web_passkeys SET revoked_at = ${input.at}
            WHERE session_id IN (${theirs}) AND revoked_at IS NULL RETURNING credential_id`
          const logins = yield* sql`UPDATE web_logins SET revoked_at = COALESCE(revoked_at, ${input.at})
            WHERE participant_prefix IS NULL AND json_extract(participant, '$.id') = ${input.participant} AND revoked_at IS NULL RETURNING code_hash`
          const sessions = yield* sql`UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ${input.at})
            WHERE json_extract(participant, '$.id') = ${input.participant} AND revoked_at IS NULL RETURNING id`

          return { logins: logins.length, sessions: sessions.length, passkeys: passkeys.length }
        }),
      )
      .pipe(Effect.mapError(storageFailure))

  /** The owner-facing view of one row: never its request hash, never the browser's request id. */
  const accessRequestOf = (row: AccessRequestRow): AccessRequest => ({
    id: row.id,
    name: row.name,
    userAgent: row.user_agent,
    address: row.address,
    host: row.host,
    matchCode: row.match_code,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  })

  /**
   * One pending request, if this address and the installation still have room: the count and the insert are one
   * transaction, so two browsers racing at the margin cannot both pass the same last slot.
   */
  const insertAccessRequest = (input: {
    readonly id: string
    readonly requestHash: string
    readonly name: string | null
    readonly userAgent: string | null
    readonly address: string
    readonly host: string
    readonly matchCode: string
    readonly createdAt: number
    readonly expiresAt: number
    readonly perAddressLimit: number
    readonly limit: number
  }): Effect.Effect<'inserted' | 'address' | 'total', WebFailure> =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const counts = yield* sql<{ readonly from_address: number; readonly total: number }>`SELECT
              COALESCE(SUM(CASE WHEN address = ${input.address} THEN 1 ELSE 0 END), 0) AS from_address,
              COUNT(*) AS total
            FROM web_access_requests WHERE status = 'pending' AND expires_at > ${input.createdAt}`
          const pending = counts[0]
          if (pending === undefined) return 'total' as const
          if (pending.from_address >= input.perAddressLimit) return 'address' as const
          if (pending.total >= input.limit) return 'total' as const
          yield* sql`INSERT INTO web_access_requests
            (id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at)
            VALUES (${input.id}, ${input.requestHash}, ${input.name}, ${input.userAgent}, ${input.address}, ${input.host}, ${input.matchCode}, 'pending', NULL, NULL, ${input.createdAt}, ${input.expiresAt})`

          return 'inserted' as const
        }),
      )
      .pipe(Effect.mapError(storageFailure))

  /** Used, denied and long-expired rows are dead weight; one request drops the oldest few, bounded like the logins. */
  const pruneAccessRequests = (at: number) =>
    sql`DELETE FROM web_access_requests WHERE rowid IN (
      SELECT rowid FROM web_access_requests WHERE (decided_at IS NOT NULL OR expires_at <= ${at}) AND created_at <= ${at - 3_600_000} LIMIT ${pruneLimit}
    )`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  /** The pending requests the owner sees, oldest first; an expired row is never listed. */
  const pendingAccessRequests = (at: number) =>
    sql`SELECT id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at, decided_at, claimed_at
      FROM web_access_requests WHERE status = 'pending' AND expires_at > ${at} ORDER BY created_at, rowid LIMIT 100`.pipe(
      Effect.flatMap(getAccessRequests),
      Effect.map(rows => rows.map(accessRequestOf)),
      Effect.mapError(storageFailure),
    )

  /**
   * The newest request that expired with no decision, still inside the prune window: an empty list names it, so an owner
   * who answers late learns the request existed and expired rather than reading "nobody is waiting".
   */
  const lastExpiredAccessRequest = (at: number) =>
    sql`SELECT id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at, decided_at, claimed_at
      FROM web_access_requests WHERE status = 'pending' AND expires_at <= ${at} ORDER BY expires_at DESC, rowid DESC LIMIT 1`.pipe(
      Effect.flatMap(getAccessRequests),
      Effect.map(rows => {
        const row = rows[0]
        return row === undefined ? null : accessRequestOf(row)
      }),
      Effect.mapError(storageFailure),
    )

  /**
   * The request an owner names: its id (`ADRCB-XHKK0`, any case) or the two-word match code the waiting page shows. A
   * code picks the one pending, unexpired request carrying it, else its newest request so the refusal says why (expired,
   * approved, used). Two pending requests with one code (one chance in 4.2 million per pair) are refused as ambiguous.
   */
  const resolveAccessId = (input: { readonly idOrCode: string; readonly at: number }) =>
    Effect.gen(function* () {
      const trimmed = input.idOrCode.trim()
      const byId = yield* sql<{ readonly id: string }>`SELECT id FROM web_access_requests WHERE id = ${trimmed.toUpperCase()}`
      const direct = byId[0]
      if (direct !== undefined) return { _tag: 'Found' as const, id: direct.id }
      const code = trimmed.toLowerCase()
      const pending = yield* sql<{ readonly id: string }>`SELECT id FROM web_access_requests
        WHERE match_code = ${code} AND status = 'pending' AND expires_at > ${input.at} LIMIT 2`
      if (pending.length > 1) return { _tag: 'Ambiguous' as const }
      const only = pending[0]
      if (only !== undefined) return { _tag: 'Found' as const, id: only.id }
      const newest = yield* sql<{ readonly id: string }>`SELECT id FROM web_access_requests
        WHERE match_code = ${code} ORDER BY created_at DESC, rowid DESC LIMIT 1`

      const latest = newest[0]
      return latest === undefined ? { _tag: 'Missing' as const } : { _tag: 'Found' as const, id: latest.id }
    }).pipe(Effect.mapError(storageFailure))

  /** What one status poll reads: the derived status, and the participant/days an approved request will mint with. */
  const accessRequestByHash = (input: { readonly requestHash: string; readonly at: number }) =>
    sql`SELECT id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at, decided_at, claimed_at
      FROM web_access_requests WHERE request_hash = ${input.requestHash}`.pipe(
      Effect.flatMap(getAccessRequests),
      Effect.map(rows => {
        const row = rows[0]
        if (row === undefined) return null
        const expired = row.expires_at <= input.at
        if (row.status === 'claimed') return { status: 'used' as const, row }
        if (row.status === 'denied') return { status: 'denied' as const, row }
        if (row.status === 'approved') return expired ? { status: 'expired' as const, row } : { status: 'approved' as const, row }
        return expired ? { status: 'expired' as const, row } : { status: 'pending' as const, row }
      }),
      Effect.mapError(storageFailure),
    )

  /**
   * Approve one pending, unexpired request: the conditional UPDATE is the decision, so a denied, expired or already
   * decided request changes no row however many callers race. The participant is the owner who approved.
   */
  const approveAccessRequest = (input: { readonly id: string; readonly participant: WebParticipant; readonly sessionDays: number; readonly at: number }) =>
    Effect.gen(function* () {
      const participant = yield* encodeParticipant(input.participant).pipe(Effect.mapError(corrupt))
      const rows = yield* sql`UPDATE web_access_requests
        SET status = 'approved', participant = ${participant}, session_days = ${input.sessionDays}, decided_at = ${input.at}
        WHERE id = ${input.id} AND status = 'pending' AND expires_at > ${input.at}
        RETURNING id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at, decided_at, claimed_at`.pipe(
        Effect.mapError(storageFailure),
      )
      const decoded = yield* getAccessRequests(rows).pipe(Effect.mapError(corrupt))
      const row = decoded[0]
      if (row === undefined) return { approved: false as const, reason: yield* accessRequestRefusal(input.id, input.at) }

      return { approved: true as const, request: accessRequestOf(row) }
    })

  /** Why an approval changed no row: a missing id, a decision already made, or an expiration. */
  const accessRequestRefusal = (id: string, at: number) =>
    sql<{ readonly status: string; readonly expires_at: number }>`SELECT status, expires_at FROM web_access_requests WHERE id = ${id}`.pipe(
      Effect.map(rows => {
        const row = rows[0]
        if (row === undefined) return 'missing' as const
        if (row.status === 'denied') return 'denied' as const
        if (row.status === 'claimed') return 'used' as const
        if (row.status === 'approved') return 'approved' as const
        return row.expires_at <= at ? ('expired' as const) : ('missing' as const)
      }),
      Effect.mapError(storageFailure),
    )

  /** Deny one pending, unexpired request: the same conditional UPDATE as approving, so a decision is final. */
  const denyAccessRequest = (input: { readonly id: string; readonly at: number }) =>
    Effect.gen(function* () {
      const rows = yield* sql`UPDATE web_access_requests SET status = 'denied', decided_at = ${input.at}
        WHERE id = ${input.id} AND status = 'pending' AND expires_at > ${input.at}
        RETURNING id, request_hash, name, user_agent, address, host, match_code, status, participant, session_days, created_at, expires_at, decided_at, claimed_at`.pipe(
        Effect.mapError(storageFailure),
      )
      const decoded = yield* getAccessRequests(rows).pipe(Effect.mapError(corrupt))
      const row = decoded[0]
      if (row === undefined) return { denied: false as const, reason: yield* accessRequestRefusal(input.id, input.at) }

      return { denied: true as const, request: accessRequestOf(row) }
    })

  /**
   * Claim an approved request for its one session: `claimed` is set first, so two status polls racing for the same
   * approval, one wins and the other reads `used`.
   */
  const claimAccessRequest = (input: { readonly requestHash: string; readonly at: number }) =>
    sql<{
      readonly participant: string | null
      readonly session_days: number | null
    }>`UPDATE web_access_requests SET status = 'claimed', claimed_at = ${input.at}
      WHERE request_hash = ${input.requestHash} AND status = 'approved' AND expires_at > ${input.at}
      RETURNING participant, session_days`.pipe(
      Effect.flatMap(rows =>
        Effect.gen(function* () {
          const row = rows[0]
          if (row === undefined) return null
          const participant = row.participant === null ? null : yield* decodeParticipant(row.participant).pipe(Effect.mapError(corrupt))

          const sessionDays = row.session_days
          if (participant === null || sessionDays === null) return null
          return { participant, sessionDays }
        }),
      ),
      Effect.mapError(storageFailure),
    )

  /**
   * A challenge a recovering phone may ask for without a session is capped per address, so nobody fills the table; one
   * for saving a passkey names its session instead, and that session is the cap.
   */
  const insertPasskeyChallenge = (input: {
    readonly challengeHash: string
    readonly sessionId: string | null
    /** The user handle a saving phone is given; null for a recovery, where the passkey names its own. */
    readonly userHandle: string | null
    readonly host: string
    readonly address: string | null
    readonly createdAt: number
    readonly expiresAt: number
    readonly perAddressLimit: number
  }) =>
    Effect.gen(function* () {
      yield* sql`DELETE FROM web_passkey_challenges WHERE expires_at <= ${input.createdAt}`
      const owner = input.sessionId === null ? sql`session_id IS NULL AND address IS ${input.address}` : sql`session_id = ${input.sessionId}`
      const live = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM web_passkey_challenges WHERE ${owner} AND used_at IS NULL`
      if ((live[0]?.n ?? 0) >= input.perAddressLimit) return 'limited' as const
      yield* sql`INSERT INTO web_passkey_challenges (challenge_hash, session_id, user_handle, host, address, created_at, expires_at)
        VALUES (${input.challengeHash}, ${input.sessionId}, ${input.userHandle}, ${input.host}, ${input.address}, ${input.createdAt}, ${input.expiresAt})`

      return 'inserted' as const
    }).pipe(Effect.mapError(storageFailure))

  /** One conditional `UPDATE`: an expired, used, other-host or other-session challenge changes no row and answers null. */
  const consumePasskeyChallenge = (input: { readonly challengeHash: string; readonly sessionId: string | null; readonly host: string; readonly at: number }) =>
    sql`UPDATE web_passkey_challenges SET used_at = ${input.at}
      WHERE challenge_hash = ${input.challengeHash} AND used_at IS NULL AND expires_at > ${input.at} AND host = ${input.host}
        AND session_id IS ${input.sessionId}
      RETURNING user_handle`.pipe(
      Effect.flatMap(getConsumed),
      Effect.map(rows => rows[0] ?? null),
      Effect.mapError(storageFailure),
    )

  const insertPasskey = (input: Omit<PasskeyRow, 'last_used_at'>) =>
    sql`INSERT INTO web_passkeys (credential_id, user_handle, session_id, rp_id, public_key, counter, backup_eligible, backed_up, created_at)
      VALUES (${input.credential_id}, ${input.user_handle}, ${input.session_id}, ${input.rp_id}, ${input.public_key}, ${input.counter},
        ${input.backup_eligible}, ${input.backed_up}, ${input.created_at})`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  /** One device across origins: walk up the `paired_by` links to its first pairing, then down to every carry. */
  const deviceTree = (sessionId: string) =>
    sql`WITH RECURSIVE up(id, paired_by) AS (
        SELECT id, paired_by FROM web_sessions WHERE id = ${sessionId}
        UNION SELECT s.id, s.paired_by FROM web_sessions s JOIN up ON s.id = up.paired_by
      ), down(id) AS (
        SELECT id FROM up UNION SELECT s.id FROM web_sessions s JOIN down ON s.paired_by = down.id
      )`

  /** The live passkeys of the device `sessionId` belongs to, across every origin it was carried to. */
  const devicePasskeys = (sessionId: string) =>
    sql`${deviceTree(sessionId)} SELECT credential_id, user_handle, session_id, rp_id, public_key, counter, backup_eligible, backed_up, created_at, last_used_at FROM web_passkeys
      WHERE session_id IN (SELECT id FROM down) AND revoked_at IS NULL`.pipe(Effect.flatMap(getPasskeys), Effect.mapError(storageFailure))

  /** A passkey that still signs in: neither it nor the session that saved it was revoked. */
  const livePasskey = (credentialId: string): Effect.Effect<PasskeyRow | null, WebFailure> =>
    sql`SELECT p.credential_id, p.user_handle, p.session_id, p.rp_id, p.public_key, p.counter, p.backup_eligible, p.backed_up, p.created_at, p.last_used_at FROM web_passkeys p
      JOIN web_sessions s ON s.id = p.session_id
      WHERE p.credential_id = ${credentialId} AND p.revoked_at IS NULL AND s.revoked_at IS NULL`.pipe(
      Effect.flatMap(getPasskeys),
      Effect.map(rows => rows[0] ?? null),
      Effect.mapError(storageFailure),
    )

  /** Compare-and-set on the signature counter: two recoveries racing on one reading cannot both move it. */
  const advancePasskey = (input: {
    readonly credentialId: string
    readonly from: number
    readonly to: number
    readonly backedUp: boolean
    readonly at: number
  }) =>
    sql`UPDATE web_passkeys SET counter = ${input.to}, backed_up = ${input.backedUp ? 1 : 0}, last_used_at = ${input.at}
      WHERE credential_id = ${input.credentialId} AND counter = ${input.from} AND revoked_at IS NULL
      RETURNING credential_id`.pipe(
      Effect.map(rows => rows.length === 1),
      Effect.mapError(storageFailure),
    )

  /** Ends the passkeys of one device and nothing else: its sessions stay signed in. */
  const removeDevicePasskeys = (input: { readonly sessionId: string; readonly at: number }) =>
    sql`${deviceTree(input.sessionId)} UPDATE web_passkeys SET revoked_at = ${input.at}
      WHERE session_id IN (SELECT id FROM down) AND revoked_at IS NULL RETURNING credential_id`.pipe(
      Effect.map(rows => rows.length),
      Effect.mapError(storageFailure),
    )

  /**
   * A recovery replaces the device's sign-in on this host: the session that saved the passkey (when it was on this host)
   * and every earlier sign-in carried from it here end now. Ended by expiry, never by revoke, so the passkey stays.
   */
  const retireOnHost = (input: { readonly device: string; readonly keep: string; readonly host: string; readonly at: number }) =>
    sql`WITH RECURSIVE down(id) AS (
        SELECT id FROM web_sessions WHERE paired_by = ${input.device} AND host = ${input.host} AND id != ${input.keep}
        UNION SELECT s.id FROM web_sessions s JOIN down ON s.paired_by = down.id
      ) UPDATE web_sessions SET expires_at = MIN(expires_at, ${input.at})
      WHERE id IN (SELECT id FROM down) OR (id = ${input.device} AND host = ${input.host})`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  return {
    removeDevicePasskeys,
    retireOnHost,
    insertPasskeyChallenge,
    consumePasskeyChallenge,
    insertPasskey,
    devicePasskeys,
    livePasskey,
    advancePasskey,
    insertLogin,
    consumeLogin,
    pruneLogins,
    insertSession,
    replaceCarried,
    byTokenHash,
    list,
    revoke,
    touchSession,
    findSession,
    extendSession,
    guestSessions,
    revokeGuests,
    revokeParticipant,
    insertAccessRequest,
    pruneAccessRequests,
    pendingAccessRequests,
    lastExpiredAccessRequest,
    resolveAccessId,
    accessRequestByHash,
    approveAccessRequest,
    denyAccessRequest,
    claimAccessRequest,
  }
}

export type WebStore = ReturnType<typeof makeWebStore>
