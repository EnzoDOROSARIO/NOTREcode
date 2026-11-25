import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PresenceStorageFailure, WatcherKind, WatchVia } from './contracts.ts'

/**
 * One row per (thread, participant, session), renewed in place by each heartbeat. `expires_at` is checked at read
 * time and expired rows are deleted by the reads and heartbeats that see them: there is no timer.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-presence-leases',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE presence_leases (
          thread TEXT NOT NULL,
          participant TEXT NOT NULL,
          session TEXT NOT NULL,
          kind TEXT NOT NULL,
          via TEXT NOT NULL,
          name TEXT,
          run_id TEXT,
          since INTEGER NOT NULL,
          seen_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          PRIMARY KEY (thread, participant, session)
        )`
        yield* sql`CREATE INDEX presence_leases_expiry ON presence_leases (expires_at)`
      }),
    ),
  },
]

const LeaseRow = Schema.Struct({
  participant: Schema.String,
  session: Schema.String,
  kind: WatcherKind,
  via: WatchVia,
  name: Schema.NullOr(Schema.String),
  run_id: Schema.NullOr(Schema.String),
  since: Schema.Number,
  seen_at: Schema.Number,
})
export type LeaseRow = typeof LeaseRow.Type
const decodeLeases = Schema.decodeUnknownEffect(Schema.Array(LeaseRow))
const decodeSince = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ since: Schema.Number })))
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ thread: Schema.String })))

const storageFailure = (cause: { readonly message: string }) =>
  new PresenceStorageFailure({
    message: `presence could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

export interface Heartbeat {
  readonly thread: string
  readonly participant: string
  readonly session: string
  readonly kind: WatcherKind
  readonly via: WatchVia
  readonly name: string | null
  readonly runId: string | null
  readonly now: number
  readonly expiresAt: number
}

export const makeLeaseStore = Effect.fn('presence store open')(function* (sql: SqlClient.SqlClient) {
  // Created by the first presence call, not at boot: an installation where nobody opens a thread has no table.
  const ready = yield* Effect.cached(
    migrate({ plugin: 'presence', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure)),
  )
  const run = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
    Effect.flatMap(ready, () => effect.pipe(Effect.mapError(storageFailure)))

  /** Deletes one thread's expired leases; returns how many went, so the caller announces the change. */
  const expire = (options: { readonly thread: string; readonly now: number }) =>
    run(Effect.map(sql`DELETE FROM presence_leases WHERE thread = ${options.thread} AND expires_at <= ${options.now} RETURNING thread`, rows => rows.length))

  /** Every thread's expired leases: the coarse sweep a heartbeat runs at most every `sweepEveryMillis`. */
  const sweep = (now: number) =>
    run(
      Effect.map(Effect.flatMap(sql`DELETE FROM presence_leases WHERE expires_at <= ${now} RETURNING thread`, decodeThreads), rows => [
        ...new Set(rows.map(row => row.thread)),
      ]),
    )

  /** Inserts or renews; a renewal of an expired row starts a new lease. Returns whether this heartbeat started one. */
  const beat = (heartbeat: Heartbeat) =>
    run(
      Effect.map(
        Effect.flatMap(
          sql`INSERT INTO presence_leases (thread, participant, session, kind, via, name, run_id, since, seen_at, expires_at)
            VALUES (${heartbeat.thread}, ${heartbeat.participant}, ${heartbeat.session}, ${heartbeat.kind}, ${heartbeat.via}, ${heartbeat.name}, ${heartbeat.runId}, ${heartbeat.now}, ${heartbeat.now}, ${heartbeat.expiresAt})
            ON CONFLICT (thread, participant, session) DO UPDATE SET
              since = CASE WHEN presence_leases.expires_at <= excluded.seen_at THEN excluded.since ELSE presence_leases.since END,
              kind = excluded.kind, via = excluded.via, name = excluded.name, run_id = excluded.run_id,
              seen_at = excluded.seen_at, expires_at = excluded.expires_at
            RETURNING since`,
          decodeSince,
        ),
        rows => rows[0]?.since === heartbeat.now,
      ),
    )

  /** Live leases of one thread, most recently seen first. */
  const live = (options: { readonly thread: string; readonly now: number; readonly limit: number }) =>
    run(
      Effect.flatMap(
        sql`SELECT participant, session, kind, via, name, run_id, since, seen_at FROM presence_leases
          WHERE thread = ${options.thread} AND expires_at > ${options.now} ORDER BY seen_at DESC LIMIT ${options.limit}`,
        decodeLeases,
      ),
    )

  const leave = (options: { readonly thread: string; readonly participant: string; readonly session: string }) =>
    run(
      Effect.map(
        sql`DELETE FROM presence_leases WHERE thread = ${options.thread} AND participant = ${options.participant} AND session = ${options.session} RETURNING thread`,
        rows => rows.length > 0,
      ),
    )

  return { expire, sweep, beat, live, leave }
})

export type LeaseStore = Effect.Success<ReturnType<typeof makeLeaseStore>>
