import { type Migration, migrate } from '@notrecode/storage'
import { Array as Arr, Clock, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type BusRecord, type BusTransport, BusTransportFailure, EventBus, EventBuses, type InProcessOptions } from './bus.ts'

const migrations: ReadonlyArray<Migration> = [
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

interface SqliteRetention {
  /** Rows kept, newest first. Default 10 000. */
  readonly maxRows?: number | undefined
  /** Rows older than this are dropped. Default one hour. */
  readonly maxAgeMs?: number | undefined
}

export interface SqliteTransportOptions {
  /**
   * How another process's records are noticed. `probe` asks for the newest offset (an index lookup, no row read) and
   * reads the table only once it moved; `poll` reads the table every `pollIntervalMs`. Local appends reach local
   * subscribers at once either way. Default `probe`.
   */
  readonly notification?: 'probe' | 'poll' | undefined
  /** `probe`: how long to wait between two looks at the newest offset while nothing arrives. Default 25 ms. */
  readonly probeIntervalMs?: number | undefined
  /**
   * `probe`: the ceiling the wait backs off to after a long quiet spell, so an idle home wakes a few times a second
   * rather than forty. Default 500 ms. Equal to `probeIntervalMs` keeps a fixed interval.
   */
  readonly probeMaxIntervalMs?: number | undefined
  /** `poll`: how often another process's records are looked for. Default 100 ms. */
  readonly pollIntervalMs?: number | undefined
  readonly retention?: SqliteRetention | undefined
}

const Appended = Schema.Array(Schema.Struct({ offset: Schema.Number }))
const decodeAppended = Schema.decodeUnknownEffect(Appended)
const Row = Schema.Struct({ offset: Schema.Number, topic: Schema.String, payload: Schema.String })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

const failure = (what: string) => (cause: { readonly message: string }) =>
  new BusTransportFailure({
    message: `events-bus sqlite: ${what} failed: ${cause.message}`,
    hint: 'Check that the SQLite file is writable and not locked by a stuck process; watchers resume once it is.',
  })

/**
 * The append-only `bus_events` table as a transport: every process on the same SQLite file appends to it and polls it
 * with its own cursor, so a CLI sees what `notre serve` publishes. Retention bounds the table by rows and age.
 */
export const sqliteTransport = Effect.fn('sqlite transport')(function* (options: SqliteTransportOptions = {}) {
  const sql = yield* SqlClient.SqlClient
  yield* migrate({ plugin: 'events-bus', migrations })
  const notification = options.notification ?? 'probe'
  const pollIntervalMs = options.pollIntervalMs ?? 100
  const probeIntervalMs = options.probeIntervalMs ?? 25
  const probeMaxIntervalMs = Math.max(probeIntervalMs, options.probeMaxIntervalMs ?? 500)
  const maxRows = options.retention?.maxRows ?? 10_000
  const maxAgeMs = options.retention?.maxAgeMs ?? 60 * 60 * 1_000
  /** The newest offset this transport has handed out or been asked for: a probe returns once the table is past it. */
  let served = 0
  const servedThrough = (offset: number) =>
    Effect.sync(() => {
      served = Math.max(served, offset)
    })
  /**
   * Waits until the table holds an offset this transport has not served: `MAX(offset)` on an `INTEGER PRIMARY KEY` is
   * one index lookup, so the quiet case never reads a row or decodes a payload. The interval doubles up to
   * `probeMaxIntervalMs`, so a home nobody talks to wakes a handful of times a second instead of forty.
   */
  const probe = (interval: number): Effect.Effect<void, BusTransportFailure> =>
    sql<{ readonly head: number | null }>`SELECT MAX(offset) AS head FROM bus_events`.pipe(
      Effect.mapError(failure('probing')),
      Effect.flatMap(rows =>
        (rows[0]?.head ?? 0) > served ? Effect.void : Effect.andThen(Effect.sleep(interval), probe(Math.min(interval * 2, probeMaxIntervalMs))),
      ),
    )

  const transport: BusTransport = {
    name: 'sqlite',
    head: sql<{ readonly head: number | null }>`SELECT MAX(offset) AS head FROM bus_events`.pipe(
      Effect.map(rows => rows[0]?.head ?? 0),
      Effect.mapError(failure('reading the head')),
    ),
    // One statement for all of them, so one commit: SQLite writes whole pages, and a commit per streamed chunk wrote
    // about 17 kB for 100 bytes of text (plugins/events-bus/README.md#design).
    append: records =>
      Arr.isReadonlyArrayNonEmpty(records)
        ? Clock.currentTimeMillis.pipe(
            Effect.flatMap(
              at =>
                sql`INSERT INTO bus_events ${sql.insert(Arr.map(records, record => ({ topic: record.topic, payload: record.payload, at })))} RETURNING offset`,
            ),
            Effect.flatMap(decodeAppended),
            Effect.flatMap(rows =>
              rows.length === records.length
                ? // SQLite does not promise the order of RETURNING rows; offsets grow in insertion order.
                  Effect.succeed(rows.map(row => row.offset).toSorted((left, right) => left - right))
                : Effect.fail({ message: `the insert returned ${rows.length} offsets for ${records.length} records` }),
            ),
            Effect.tap(offsets => servedThrough(offsets.at(-1) ?? 0)),
            Effect.mapError(failure('appending')),
          )
        : Effect.succeed([]),
    readAfter: (offset, limit) =>
      sql`SELECT offset, topic, payload FROM bus_events WHERE offset > ${offset} ORDER BY offset LIMIT ${limit}`.pipe(
        Effect.flatMap(decodeRows),
        Effect.tap(rows => servedThrough(rows.at(-1)?.offset ?? offset)),
        Effect.map((rows): ReadonlyArray<BusRecord> => rows),
        Effect.mapError(failure('reading')),
      ),
    wait:
      notification === 'poll'
        ? Effect.sleep(pollIntervalMs)
        : Effect.suspend(() => probe(probeIntervalMs)).pipe(
            Effect.catch(error =>
              Effect.andThen(
                Effect.logWarning('events-bus: looking for another process’s rows failed; the next look retries', { error: error.message }),
                Effect.sleep(pollIntervalMs),
              ),
            ),
          ),
    prune: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const head = yield* sql<{ readonly head: number | null }>`SELECT MAX(offset) AS head FROM bus_events`
      const keepAfter = (head[0]?.head ?? 0) - maxRows
      // Each DELETE runs only when a read found a row for it: a DELETE takes the write lock even when it removes
      // nothing, and node:sqlite waits on a busy database synchronously, so an idle prune stalled the whole process.
      const pastRows = yield* sql`SELECT 1 FROM bus_events WHERE offset <= ${keepAfter} LIMIT 1`
      const byRows = pastRows.length === 0 ? [] : yield* sql`DELETE FROM bus_events WHERE offset <= ${keepAfter} RETURNING offset`
      const pastAge = yield* sql`SELECT 1 FROM bus_events WHERE at < ${now - maxAgeMs} LIMIT 1`
      const byAge = pastAge.length === 0 ? [] : yield* sql`DELETE FROM bus_events WHERE at < ${now - maxAgeMs} RETURNING offset`

      return byRows.length + byAge.length
    }).pipe(Effect.mapError(failure('pruning')), Effect.withSpan('events-bus prune', { attributes: { transport: 'sqlite' } })),
  }
  return transport
})

interface SqliteBusOptions extends InProcessOptions, SqliteTransportOptions {
  readonly pruneEveryMs?: number | undefined
  /** Records one read returns from the follower. Default 256. */
  readonly batchSize?: number | undefined
  /** How long a value published as `batched` may wait for others to share its write. Default 50 ms. */
  readonly batchMs?: number | undefined
}

/** `EventBus` over the `SqlClient` the entry point provides: the cross-process backend for several processes on one home. */
export const layerSqlite = (options: SqliteBusOptions = {}) =>
  Layer.effect(
    EventBus,
    Effect.flatMap(sqliteTransport(options), transport =>
      EventBuses.overTransport({
        transport,
        capacity: options.capacity,
        pruneEveryMs: options.pruneEveryMs,
        batchSize: options.batchSize,
        batchMs: options.batchMs,
      }),
    ),
  )
