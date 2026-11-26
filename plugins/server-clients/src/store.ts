import { type Migration, migrate } from '@maocode/storage-sqlite'
import { ClientInfo } from '@maocode/transport'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type HistorySession, ServerClientsStorageFailure, type SessionParticipant, SessionTransport, SessionVia } from './contracts.ts'

/**
 * One row per session, opened when the transport opens it and closed when it closes (never one row per call). The table
 * appears with the first tracked session, not at boot: an installation whose server nobody reaches keeps no table.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-server-client-sessions',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE server_client_sessions (
          id TEXT PRIMARY KEY,
          transport TEXT NOT NULL,
          participant TEXT NOT NULL,
          participant_kind TEXT NOT NULL,
          installation TEXT,
          via TEXT NOT NULL,
          client_kind TEXT,
          client_name TEXT,
          client_version TEXT,
          host TEXT,
          os_user TEXT,
          remote_address TEXT,
          remote INTEGER NOT NULL,
          opened_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          closed_at INTEGER,
          calls INTEGER NOT NULL
        )`
        yield* sql`CREATE INDEX server_client_sessions_pair ON server_client_sessions (participant, host)`
      }),
    ),
  },
]

/** A session as the transport announced it, flattened for the row. */
export interface StoredSession {
  readonly id: string
  readonly transport: SessionTransport
  readonly participant: SessionParticipant
  readonly via: SessionVia
  readonly client: ClientInfo | null
  readonly remoteAddress: string | null
  readonly remote: boolean
  readonly openedAt: number
  readonly lastSeenAt: number
  readonly calls: number
}

const HistoryRow = Schema.Struct({
  id: Schema.String,
  transport: SessionTransport,
  participant: Schema.String,
  participant_kind: Schema.String,
  installation: Schema.NullOr(Schema.String),
  via: SessionVia,
  client_kind: Schema.NullOr(Schema.String),
  client_name: Schema.NullOr(Schema.String),
  client_version: Schema.NullOr(Schema.String),
  host: Schema.NullOr(Schema.String),
  os_user: Schema.NullOr(Schema.String),
  remote_address: Schema.NullOr(Schema.String),
  remote: Schema.Number,
  opened_at: Schema.Number,
  last_seen_at: Schema.Number,
  closed_at: Schema.NullOr(Schema.Number),
  calls: Schema.Number,
})
type HistoryRow = typeof HistoryRow.Type
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(HistoryRow))
const decodeSeen = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ seen: Schema.Number })))

const storageFailure = (cause: { readonly message: string }) =>
  new ServerClientsStorageFailure({
    message: `server client sessions could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

/** A client's self-reported identity from its columns, or null when it never said. */
const clientOf = (row: HistoryRow): ClientInfo | null => {
  if (row.client_kind === null) return null
  const pairs = [
    ['kind', row.client_kind],
    ['name', row.client_name],
    ['version', row.client_version],
    ['host', row.host],
    ['user', row.os_user],
  ] as const
  const decoded = Schema.decodeUnknownOption(ClientInfo)(Object.fromEntries(pairs.filter(([, value]) => value !== null)))
  return Option.isSome(decoded) ? decoded.value : null
}

const historyOf = (row: HistoryRow): HistorySession => ({
  id: row.id,
  transport: row.transport,
  participant: { id: row.participant, kind: row.participant_kind, installation: row.installation },
  via: row.via,
  client: clientOf(row),
  remoteAddress: row.remote_address,
  remote: row.remote !== 0,
  openedAt: row.opened_at,
  lastSeenAt: row.last_seen_at,
  closedAt: row.closed_at,
  calls: row.calls,
})

export const makeSessionStore = Effect.fn('server clients store open')(function* (sql: SqlClient.SqlClient) {
  // Created by the first tracked session: a process that never serves keeps no table.
  const ready = yield* Effect.cached(
    migrate({ plugin: 'server-clients', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure)),
  )
  const run = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
    Effect.flatMap(ready, () => effect.pipe(Effect.mapError(storageFailure)))

  const insertOpened = (session: StoredSession) =>
    run(
      Effect.as(
        sql`INSERT OR REPLACE INTO server_client_sessions
          (id, transport, participant, participant_kind, installation, via, client_kind, client_name, client_version, host, os_user, remote_address, remote, opened_at, last_seen_at, closed_at, calls)
          VALUES (${session.id}, ${session.transport}, ${session.participant.id}, ${session.participant.kind}, ${session.participant.installation},
            ${session.via}, ${session.client?.kind ?? null}, ${session.client?.name ?? null}, ${session.client?.version ?? null},
            ${session.client?.host ?? null}, ${session.client?.user ?? null}, ${session.remoteAddress}, ${session.remote ? 1 : 0},
            ${session.openedAt}, ${session.lastSeenAt}, ${null}, ${session.calls})`,
        undefined,
      ),
    )

  const markClosed = (options: { readonly id: string; readonly closedAt: number; readonly lastSeenAt: number; readonly calls: number }) =>
    run(
      Effect.as(
        sql`UPDATE server_client_sessions SET closed_at = ${options.closedAt}, last_seen_at = ${options.lastSeenAt}, calls = ${options.calls}
          WHERE id = ${options.id} AND closed_at IS NULL`,
        undefined,
      ),
    )

  /** Rows a crashed server left open (`closed_at IS NULL`) are closed now, so history never lists a session as live. */
  const closeDangling = (now: number) =>
    run(Effect.map(sql`UPDATE server_client_sessions SET closed_at = ${now} WHERE closed_at IS NULL RETURNING id`, rows => rows.length))

  const history = (options: { readonly limit: number; readonly participant: string | undefined }) => {
    const columns =
      'id, transport, participant, participant_kind, installation, via, client_kind, client_name, client_version, host, os_user, remote_address, remote, opened_at, last_seen_at, closed_at, calls'
    return run(
      Effect.flatMap(
        options.participant === undefined
          ? sql`SELECT ${sql.literal(columns)} FROM server_client_sessions ORDER BY opened_at DESC, id DESC LIMIT ${options.limit}`
          : sql`SELECT ${sql.literal(columns)} FROM server_client_sessions WHERE participant = ${options.participant} ORDER BY opened_at DESC, id DESC LIMIT ${options.limit}`,
        decodeRows,
      ),
    ).pipe(Effect.map(rows => rows.map(historyOf)))
  }

  /** Whether this participant already connected from this host (or address) before this session: the notification key. */
  const seenBefore = (options: { readonly participant: string; readonly host: string; readonly excludeId: string }) =>
    run(
      Effect.flatMap(
        sql`SELECT EXISTS(
          SELECT 1 FROM server_client_sessions
          WHERE participant = ${options.participant} AND COALESCE(host, remote_address, '') = ${options.host} AND id <> ${options.excludeId}
        ) AS seen`,
        decodeSeen,
      ),
    ).pipe(Effect.map(rows => (rows[0]?.seen ?? 0) !== 0))

  const prune = (olderThan: number) =>
    run(Effect.map(sql`DELETE FROM server_client_sessions WHERE closed_at IS NOT NULL AND opened_at < ${olderThan} RETURNING id`, rows => rows.length))

  return { insertOpened, markClosed, closeDangling, history, seenBefore, prune }
})

export type SessionStore = Effect.Success<ReturnType<typeof makeSessionStore>>
