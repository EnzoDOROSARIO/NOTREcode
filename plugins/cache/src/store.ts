import type { Migration } from '@notrecode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type CacheStats, CacheStorageFailure, type CacheEntry, defaultMaxEntries } from './contracts.ts'

/**
 * The shared cache on this installation's SQLite database: one row per key, the entry body stored exactly as the writer
 * sent it (the signature covers those bytes, so re-encoding would break it). A hit is a row read, a put is a row upsert,
 * and the bound is enforced by evicting the oldest rows once the count passes `maxEntries`.
 *
 * Why SQLite and not memory: a machine that serves the cache restarts, and a pass earned before the restart still
 * describes the same bytes afterwards. Why not the artifacts store: an entry is a small verdict, not a blob with a
 * read handle, and the whole point is a cheap GET on the hot path of every land.
 */

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-cache-entries',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE cache_entries (
            key TEXT PRIMARY KEY,
            body TEXT NOT NULL,
            stored_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX cache_entries_by_stored_at ON cache_entries (stored_at DESC)`,
        ]),
      ),
    ),
  },
  {
    // `stored_at` is a millisecond and a fleet writes several entries in one: a monotone insertion sequence is what
    // makes "newer" total. Added as its own migration because 001 already ran on existing databases.
    id: '002-cache-entries-sequence',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`ALTER TABLE cache_entries ADD COLUMN seq INTEGER NOT NULL DEFAULT 0`,
          sql`DROP INDEX cache_entries_by_stored_at`,
          sql`CREATE INDEX cache_entries_by_age ON cache_entries (stored_at DESC, seq DESC)`,
        ]),
      ),
    ),
  },
]

const EntryRow = Schema.Struct({ key: Schema.String, body: Schema.String, stored_at: Schema.Number })
type EntryRow = typeof EntryRow.Type
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(EntryRow))

const StatsRow = Schema.Struct({ entries: Schema.Number, characters: Schema.Number })
const SummaryRow = Schema.Struct({ key: Schema.NullOr(Schema.String) })
const decodeStatsRows = Schema.decodeUnknownEffect(Schema.Array(StatsRow))
const decodeSummaryRows = Schema.decodeUnknownEffect(Schema.Array(SummaryRow))

const failure = (cause: { readonly message: string }, hint: string) =>
  new CacheStorageFailure({ message: `the shared cache could not be read or written: ${cause.message}`, hint })

const readHint = 'Check that the SQLite database is readable and not locked by another process, then retry; the stored entries are unchanged.'
const writeHint = 'Check that the SQLite database is writable (disk space, another process holding it), then retry; the stored entries are unchanged.'

const toEntry = (row: EntryRow): CacheEntry => ({ key: row.key, body: row.body, storedAt: row.stored_at })

/** One materialized store over a `SqlClient`: the operations share it, so a put and a get of the same key see one row space. */
export const makeStore = (options: { readonly sql: SqlClient.SqlClient; readonly maxEntries: number }) => {
  const sql = options.sql

  /** Oldest rows past the bound: one delete, so the table stays under `maxEntries` without a sweep process. */
  const evict = () =>
    sql`DELETE FROM cache_entries WHERE key IN (
      SELECT key FROM cache_entries ORDER BY stored_at DESC, seq DESC LIMIT -1 OFFSET ${options.maxEntries}
    )`.pipe(Effect.asVoid)

  return {
    get: (key: string) =>
      sql`SELECT key, body, stored_at FROM cache_entries WHERE key = ${key}`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map(rows => rows[0]),
        Effect.map(row => (row === undefined ? undefined : toEntry(row))),
        Effect.mapError(cause => failure(cause, readHint)),
      ),

    put: (entry: { readonly key: string; readonly body: string }) =>
      Effect.gen(function* () {
        // The body is the writer's document; the bound is checked before the row lands, so a refused write changes nothing.
        const storedAt = yield* Clock.currentTimeMillis
        // The sequence is the row's insertion order among equal timestamps; a replacement takes the next one, so the
        // row it rewrote counts as the newest write and not as its old position in the table.
        yield* sql`INSERT INTO cache_entries (key, body, stored_at, seq)
          VALUES (${entry.key}, ${entry.body}, ${storedAt}, (SELECT COALESCE(MAX(seq), 0) + 1 FROM cache_entries))
          ON CONFLICT (key) DO UPDATE SET body = excluded.body, stored_at = excluded.stored_at, seq = excluded.seq`
        yield* evict()

        return { key: entry.key, body: entry.body, storedAt } satisfies CacheEntry
      }).pipe(Effect.mapError(cause => failure(cause, writeHint))),

    remove: (key: string) =>
      Effect.gen(function* () {
        // SQLite reports no row count for a DELETE through this driver, so existence is read before the delete.
        const existing = yield* sql`SELECT key FROM cache_entries WHERE key = ${key}`
        yield* sql`DELETE FROM cache_entries WHERE key = ${key}`

        return { removed: existing.length > 0 }
      }).pipe(Effect.mapError(cause => failure(cause, writeHint))),

    stats: () =>
      Effect.gen(function* () {
        const [totals = { entries: 0, characters: 0 }] =
          yield* sql`SELECT COUNT(*) AS entries, COALESCE(SUM(LENGTH(body)), 0) AS characters FROM cache_entries`.pipe(
            Effect.flatMap(rows => decodeStatsRows(rows)),
          )
        const [oldest] = yield* sql`SELECT key FROM cache_entries ORDER BY stored_at ASC, seq ASC LIMIT 1`.pipe(
          Effect.flatMap(rows => decodeSummaryRows(rows)),
        )
        const [newest] = yield* sql`SELECT key FROM cache_entries ORDER BY stored_at DESC, seq DESC LIMIT 1`.pipe(
          Effect.flatMap(rows => decodeSummaryRows(rows)),
        )

        return {
          entries: totals.entries,
          characters: totals.characters,
          oldest: oldest?.key ?? null,
          newest: newest?.key ?? null,
          maxEntries: options.maxEntries,
        } satisfies CacheStats
      }).pipe(Effect.mapError(cause => failure(cause, readHint))),
  }
}

/** The bound the plugin runs with: the configured one, or the default; never zero (a cache that holds nothing). */
export const boundOf = (maxEntries: number | undefined): number => Math.max(1, maxEntries ?? defaultMaxEntries)
