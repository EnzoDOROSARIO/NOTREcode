import { migrate, transaction } from '@maocode/storage-sqlite'
import { Effect, Exit, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { expect } from './expect.ts'
import { type AdapterCase, type AdapterImplementation, runAdapterSuite } from './run.ts'

const Row = Schema.Struct({
  id: Schema.Number,
  label: Schema.NullOr(Schema.String),
  amount: Schema.NullOr(Schema.Number),
  bytes: Schema.NullOr(Schema.Uint8Array),
})
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))

const createTable = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS conformance_items (id INTEGER PRIMARY KEY, label TEXT, amount REAL, bytes BLOB)`.pipe(Effect.asVoid)

/**
 * What every SQLite driver behind `@maocode/storage-sqlite` must do the same (Node, Bun, Durable Objects): plugins write
 * one SQL dialect and rely on migrations, transactions and value types behaving identically.
 */
export const sqlStorageCases: ReadonlyArray<AdapterCase<SqlClient.SqlClient>> = [
  {
    name: 'migrations apply once and are recorded',
    run: sql =>
      Effect.gen(function* () {
        const migrations = [{ id: '001-items', run: createTable(sql) }]
        const first = yield* migrate({ plugin: 'conformance', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        const second = yield* migrate({ plugin: 'conformance', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        return { first, second }
      }),
  },
  {
    name: 'integers, reals, unicode text, blobs and nulls round-trip',
    run: sql =>
      Effect.gen(function* () {
        yield* createTable(sql)
        const bytes = Uint8Array.of(0, 1, 127, 128, 255)
        yield* sql`INSERT INTO conformance_items (id, label, amount, bytes) VALUES (${9_007_199_254_740_991}, ${'héllo ✓ 日本'}, ${1.5}, ${bytes})`
        yield* sql`INSERT INTO conformance_items (id, label, amount, bytes) VALUES (${2}, ${null}, ${null}, ${null})`
        const rows = yield* decodeRows(yield* sql`SELECT id, label, amount, bytes FROM conformance_items ORDER BY id`)
        return rows.map(row => ({ id: row.id, label: row.label, amount: row.amount, bytes: row.bytes === null ? null : [...row.bytes] }))
      }),
  },
  {
    name: 'a failed transaction rolls everything back',
    run: sql =>
      Effect.gen(function* () {
        yield* createTable(sql)
        const exit = yield* Effect.exit(
          transaction(Effect.andThen(sql`INSERT INTO conformance_items (id, label) VALUES (${1}, ${'kept?'})`, Effect.fail('abort'))).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
        )
        yield* expect(Exit.isFailure(exit), 'the transaction did not fail')
        return (yield* sql`SELECT id FROM conformance_items`).length
      }),
  },
  {
    name: 'INSERT … RETURNING reports the new row',
    run: sql =>
      Effect.gen(function* () {
        yield* createTable(sql)
        const rows = yield* sql`INSERT INTO conformance_items (label) VALUES (${'returned'}) RETURNING id, label`
        return rows.length
      }),
  },
  {
    name: 'foreign keys are enforced',
    run: sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS conformance_parents (id INTEGER PRIMARY KEY)`
        yield* sql`CREATE TABLE IF NOT EXISTS conformance_children (id INTEGER PRIMARY KEY, parent INTEGER NOT NULL REFERENCES conformance_parents(id))`
        const exit = yield* Effect.exit(sql`INSERT INTO conformance_children (id, parent) VALUES (${1}, ${42})`)
        return Exit.isFailure(exit)
      }),
  },
]

/** Runs the SQL storage suite on each driver layer's client (Node file, Node memory, Bun, Durable Object…). */
export const sqlStorageConformance = <R>(options: { readonly implementations: ReadonlyArray<AdapterImplementation<SqlClient.SqlClient, R>> }) =>
  runAdapterSuite({ suite: 'sql storage', cases: sqlStorageCases, implementations: options.implementations })
