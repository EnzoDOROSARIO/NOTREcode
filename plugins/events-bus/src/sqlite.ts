import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Clock, Effect, Layer, PubSub, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type BusRecord, type BusTransport, BusTransportFailure, EventBus, EventBuses, type InProcessOptions } from './bus.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-bus-events',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE bus_events (
          offset INTEGER PRIMARY KEY AUTOINCREMENT,
          topic TEXT NOT NULL,
          payload TEXT NOT NULL,
          at INTEGER NOT NULL
        )`,
      ),
    ),
  },
]

export interface SqliteRetention {
  /** Rows kept, newest first. Default 10 000. */
  readonly maxRows?: number | undefined
  /** Rows older than this are dropped. Default one hour. */
  readonly maxAgeMs?: number | undefined
}

export interface SqliteTransportOptions {
  /** How often another process's records are looked for. A local append wakes the reader at once. Default 100 ms. */
  readonly pollIntervalMs?: number | undefined
  readonly retention?: SqliteRetention | undefined
}

const Row = Schema.Struct({ offset: Schema.Number, topic: Schema.String, payload: Schema.String })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

const failure = (what: string) => (cause: { readonly message: string }) =>
  new BusTransportFailure({
    message: `events-bus sqlite: ${what} failed: ${cause.message}`,
    hint: 'Check that the SQLite file is writable and not locked by a stuck process; watchers resume once it is.',
  })

/**
 * The append-only `bus_events` table as a transport: every process on the same SQLite file appends to it and polls it
 * with its own cursor, so a CLI sees what `mao serve` publishes. Retention bounds the table by rows and age.
 */
export const sqliteTransport = (options: SqliteTransportOptions = {}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'events-bus', migrations })
    const pollIntervalMs = options.pollIntervalMs ?? 100
    const maxRows = options.retention?.maxRows ?? 10_000
    const maxAgeMs = options.retention?.maxAgeMs ?? 60 * 60 * 1_000
    const appended = yield* PubSub.sliding<void>(1)
    const wakeups = yield* PubSub.subscribe(appended)

    const transport: BusTransport = {
      name: 'sqlite',
      head: sql<{ readonly head: number | null }>`SELECT MAX(offset) AS head FROM bus_events`.pipe(
        Effect.map(rows => rows[0]?.head ?? 0),
        Effect.mapError(failure('reading the head')),
      ),
      append: record =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap(at => sql`INSERT INTO bus_events (topic, payload, at) VALUES (${record.topic}, ${record.payload}, ${at})`),
          Effect.andThen(PubSub.publish(appended, undefined)),
          Effect.asVoid,
          Effect.mapError(failure('appending')),
        ),
      readAfter: (offset, limit) =>
        sql`SELECT offset, topic, payload FROM bus_events WHERE offset > ${offset} ORDER BY offset LIMIT ${limit}`.pipe(
          Effect.flatMap(decodeRows),
          Effect.map((rows): ReadonlyArray<BusRecord> => rows),
          Effect.mapError(failure('reading')),
        ),
      wait: Effect.raceFirst(PubSub.take(wakeups), Effect.sleep(pollIntervalMs)).pipe(Effect.asVoid),
      prune: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const head = yield* sql<{ readonly head: number | null }>`SELECT MAX(offset) AS head FROM bus_events`
        const keepAfter = (head[0]?.head ?? 0) - maxRows
        const byRows = yield* sql`DELETE FROM bus_events WHERE offset <= ${keepAfter} RETURNING offset`
        const byAge = yield* sql`DELETE FROM bus_events WHERE at < ${now - maxAgeMs} RETURNING offset`
        return byRows.length + byAge.length
      }).pipe(Effect.mapError(failure('pruning')), Effect.withSpan('events-bus prune', { attributes: { transport: 'sqlite' } })),
    }
    return transport
  })

export interface SqliteBusOptions extends InProcessOptions, SqliteTransportOptions {
  readonly pruneEveryMs?: number | undefined
}

/** `EventBus` over the `SqlClient` the entry point provides: the cross-process backend for several processes on one home. */
export const layerSqlite = (options: SqliteBusOptions = {}) =>
  Layer.effect(
    EventBus,
    Effect.flatMap(sqliteTransport(options), transport =>
      EventBuses.overTransport({ transport, capacity: options.capacity, pruneEveryMs: options.pruneEveryMs }),
    ),
  )
