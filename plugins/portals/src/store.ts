import type { Migration } from '@maocode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Portal, PortalCarrier, PortalEvent, PortalEventKind, type PortalRoute, PortalStatus, PortalStorageFailure } from './contracts.ts'

/**
 * One row per portal, one row per event. The store knows nothing about rights, listening ports or expiry decisions:
 * it inserts, flips `closed_at`, moves `expires_at` and appends events. The plugin derives `status` on every read from
 * `closed_at` and `expires_at`, so an expired portal needs no sweeper to stop working.
 */

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-portals',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE portals (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          owner TEXT NOT NULL,
          port INTEGER NOT NULL,
          process TEXT,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          closed_at INTEGER
        )`,
      ),
    ),
  },
  {
    id: '002-portals-by-thread',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`CREATE INDEX portals_by_thread ON portals (thread_id, created_at DESC)`)),
  },
  {
    id: '003-portal-events',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE portal_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          portal_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          participant TEXT,
          carrier TEXT,
          streams INTEGER NOT NULL DEFAULT 0,
          bytes_in INTEGER NOT NULL DEFAULT 0,
          bytes_out INTEGER NOT NULL DEFAULT 0
        )`,
      ),
    ),
  },
  {
    id: '004-portal-events-by-thread',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE INDEX portal_events_by_thread ON portal_events (thread_id, at DESC, id DESC)`),
    ),
  },
  {
    id: '005-portals-public-url',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE portals ADD COLUMN public_url TEXT`)),
  },
  {
    id: '006-portal-routes',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE portal_routes (
          portal_id TEXT PRIMARY KEY REFERENCES portals (id),
          epoch TEXT NOT NULL,
          port INTEGER NOT NULL,
          generation INTEGER NOT NULL,
          since INTEGER NOT NULL
        )`,
      ),
    ),
  },
]

const Row = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  owner: Schema.String,
  port: Schema.Int,
  process: Schema.NullOr(Schema.String),
  title: Schema.String,
  public_url: Schema.NullOr(Schema.String),
  created_at: Schema.Int,
  expires_at: Schema.Int,
  closed_at: Schema.NullOr(Schema.Int),
})
type Row = typeof Row.Type

const EventRow = Schema.Struct({
  id: Schema.Int,
  portal_id: Schema.String,
  thread_id: Schema.String,
  at: Schema.Int,
  kind: PortalEventKind,
  participant: Schema.NullOr(Schema.String),
  carrier: Schema.NullOr(PortalCarrier),
  streams: Schema.Int,
  bytes_in: Schema.Int,
  bytes_out: Schema.Int,
})
type EventRow = typeof EventRow.Type

const RouteRow = Schema.Struct({
  portal_id: Schema.String,
  epoch: Schema.String,
  port: Schema.Int,
  generation: Schema.Int,
  since: Schema.Int,
})
type RouteRow = typeof RouteRow.Type

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeRouteRows = Schema.decodeUnknownEffect(Schema.Array(RouteRow))
const decodeEventRows = Schema.decodeUnknownEffect(Schema.Array(EventRow))

const storageFailure = (cause: { readonly message?: string; readonly _tag?: string }) =>
  new PortalStorageFailure({
    message: `the portals could not be read or written: ${cause.message ?? cause._tag ?? 'unknown error'}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

/** A portal as it is inserted: everything except `status`, which depends on "now". */
export interface NewPortal {
  readonly id: string
  readonly thread: string
  readonly owner: string
  readonly port: number
  readonly process: string | null
  readonly title: string
  readonly publicUrl: string | null
  readonly createdAt: number
  readonly expiresAt: number
  readonly closedAt: number | null
}

export interface NewPortalEvent {
  readonly portal: string
  readonly thread: string
  readonly at: number
  readonly kind: PortalEventKind
  readonly participant: string | null
  readonly carrier: PortalCarrier | null
  readonly streams: number
  readonly bytesIn: number
  readonly bytesOut: number
}

const storedOf = (row: Row): NewPortal => ({
  id: row.id,
  thread: row.thread_id,
  owner: row.owner,
  port: row.port,
  process: row.process,
  title: row.title,
  publicUrl: row.public_url,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  closedAt: row.closed_at,
})

/** `closed` wins over `expired`: a portal closed before its TTL was still closed by a person. */
const statusOf = (portal: { readonly closedAt: number | null; readonly expiresAt: number }, now: number): PortalStatus => {
  if (portal.closedAt !== null) return 'closed'
  if (portal.expiresAt <= now) return 'expired'
  return 'open'
}

const portalOf = (portal: NewPortal, now: number): Portal => ({ ...portal, status: statusOf(portal, now) })

const eventOf = (row: EventRow): PortalEvent => ({
  id: row.id,
  portal: row.portal_id,
  thread: row.thread_id,
  at: row.at,
  kind: row.kind,
  participant: row.participant,
  carrier: row.carrier,
  streams: row.streams,
  bytesIn: row.bytes_in,
  bytesOut: row.bytes_out,
})

const routeOf = (row: RouteRow): PortalRoute => ({
  portal: row.portal_id,
  epoch: row.epoch,
  port: row.port,
  generation: row.generation,
  since: row.since,
})

const selected = 'id, thread_id, owner, port, process, title, public_url, created_at, expires_at, closed_at'
/** A portal without a route row is where it was opened: generation 0, no move epoch yet. */
const selectedRoute =
  "p.id AS portal_id, COALESCE(r.epoch, '') AS epoch, p.port AS port, COALESCE(r.generation, 0) AS generation, COALESCE(r.since, p.created_at) AS since"
const selectedEvent = 'id, portal_id, thread_id, at, kind, participant, carrier, streams, bytes_in, bytes_out'

export const makePortalsStore = (sql: SqlClient.SqlClient) => {
  const columns = sql.literal(selected)
  const eventColumns = sql.literal(selectedEvent)

  const insert = (portal: NewPortal) =>
    sql`INSERT INTO portals (id, thread_id, owner, port, process, title, public_url, created_at, expires_at, closed_at)
      VALUES (${portal.id}, ${portal.thread}, ${portal.owner}, ${portal.port}, ${portal.process}, ${portal.title}, ${portal.publicUrl}, ${portal.createdAt}, ${portal.expiresAt}, ${portal.closedAt})`.pipe(
      Effect.asVoid,
      Effect.mapError(storageFailure),
    )

  const one = (rows: ReadonlyArray<Row>, now: number) =>
    Option.match(Option.fromUndefinedOr(rows[0]), { onNone: () => null, onSome: row => portalOf(storedOf(row), now) })

  const byId = (input: { readonly id: string; readonly now: number }) =>
    sql`SELECT ${columns} FROM portals WHERE id = ${input.id}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => one(rows, input.now)),
      Effect.mapError(storageFailure),
    )

  const list = (input: { readonly thread: string; readonly now: number }) =>
    sql`SELECT ${columns} FROM portals WHERE thread_id = ${input.thread} ORDER BY created_at DESC, id DESC`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => rows.map(row => portalOf(storedOf(row), input.now))),
      Effect.mapError(storageFailure),
    )

  /** A closed portal keeps no public URL: the tunnel is stopped with it, so the list never offers a dead link. */
  const close = (input: { readonly id: string; readonly at: number }) =>
    sql`UPDATE portals SET closed_at = COALESCE(closed_at, ${input.at}), public_url = NULL WHERE id = ${input.id} RETURNING ${columns}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => one(rows, input.at)),
      Effect.mapError(storageFailure),
    )

  const extend = (input: { readonly id: string; readonly expiresAt: number; readonly now: number }) =>
    sql`UPDATE portals SET expires_at = ${input.expiresAt} WHERE id = ${input.id} RETURNING ${columns}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => one(rows, input.now)),
      Effect.mapError(storageFailure),
    )

  /** Record (or forget, with `null`) the URL a tunnel printed; every other field of the portal stays. */
  const publish = (input: { readonly id: string; readonly publicUrl: string | null; readonly now: number }) =>
    sql`UPDATE portals SET public_url = ${input.publicUrl} WHERE id = ${input.id} RETURNING ${columns}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => one(rows, input.now)),
      Effect.mapError(storageFailure),
    )

  /** Where a portal forwards now, or `null` for a portal that is not there. */
  const route = (input: { readonly id: string; readonly now: number }) =>
    sql`SELECT ${sql.literal(selectedRoute)} FROM portals p LEFT JOIN portal_routes r ON r.portal_id = p.id WHERE p.id = ${input.id}`.pipe(
      Effect.flatMap(decodeRouteRows),
      Effect.map(rows => Option.match(Option.fromUndefinedOr(rows[0]), { onNone: () => null, onSome: row => routeOf(row) })),
      Effect.mapError(storageFailure),
    )

  /**
   * The one move a portal takes at a generation: the row is written only when the generation the caller read is still
   * the current one, and the portal's own `port` follows it so a manager reads the port viewers reach.
   */
  const moveRoute = (input: { readonly id: string; readonly epoch: string; readonly port: number; readonly since: number }) =>
    Effect.gen(function* () {
      const current = yield* route({ id: input.id, now: input.since })
      if (current === null) return null
      const written =
        current.generation === 0
          ? yield* sql`INSERT INTO portal_routes (portal_id, epoch, port, generation, since)
              VALUES (${input.id}, ${input.epoch}, ${input.port}, 1, ${input.since})
              ON CONFLICT (portal_id) DO NOTHING
              RETURNING portal_id, epoch, port, generation, since`.pipe(Effect.flatMap(decodeRouteRows))
          : yield* sql`UPDATE portal_routes SET epoch = ${input.epoch}, port = ${input.port}, generation = generation + 1, since = ${input.since}
              WHERE portal_id = ${input.id} AND generation = ${current.generation}
              RETURNING portal_id, epoch, port, generation, since`.pipe(Effect.flatMap(decodeRouteRows))
      const moved = written[0]
      if (moved === undefined) return null
      yield* sql`UPDATE portals SET port = ${input.port} WHERE id = ${input.id}`
      return routeOf(moved)
    }).pipe(sql.withTransaction, Effect.mapError(storageFailure))

  const recordEvent = (event: NewPortalEvent) =>
    sql`INSERT INTO portal_events (portal_id, thread_id, at, kind, participant, carrier, streams, bytes_in, bytes_out)
      VALUES (${event.portal}, ${event.thread}, ${event.at}, ${event.kind}, ${event.participant}, ${event.carrier}, ${event.streams}, ${event.bytesIn}, ${event.bytesOut})`.pipe(
      Effect.asVoid,
      Effect.mapError(storageFailure),
    )

  const events = (input: { readonly thread: string; readonly limit: number }) =>
    sql`SELECT ${eventColumns} FROM portal_events WHERE thread_id = ${input.thread} ORDER BY at DESC, id DESC LIMIT ${input.limit}`.pipe(
      Effect.flatMap(decodeEventRows),
      Effect.map(rows => rows.map(eventOf)),
      Effect.mapError(storageFailure),
    )

  return { insert, byId, list, close, extend, publish, route, moveRoute, recordEvent, events }
}

export type PortalsStore = ReturnType<typeof makePortalsStore>
