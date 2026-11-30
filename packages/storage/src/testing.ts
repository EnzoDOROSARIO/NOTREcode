import { Effect, Exit, Schema, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrate, type Migration, transaction } from './index.ts'

/**
 * An implementation broke the driver contract outright: the case fails with what it saw, so a driver that is not
 * substitutable is named rather than silently counted as agreeing.
 */
class StorageContractBreach extends Schema.TaggedError<StorageContractBreach>()('StorageContractBreach', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const expect = (condition: boolean, message: string): Effect.Effect<void, StorageContractBreach> =>
  condition
    ? Effect.void
    : Effect.fail(
        new StorageContractBreach({
          message,
          hint: 'Make the driver honour what @maocode/storage documents; the SQLite driver shows the expected value.',
        }),
      )

/**
 * One scenario every driver must satisfy on a fresh database. `run` fails (or dies) when the driver breaks the contract
 * outright; otherwise it returns an observation, and every driver must observe the same value.
 */
export interface StorageCase {
  readonly name: string
  readonly run: (sql: SqlClient.SqlClient) => Effect.Effect<Schema.Json, unknown, Scope.Scope>
}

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
 * A two-migration batch on a table of its own, for the cases that need a batch to stop partway: 001 creates the table
 * without `IF NOT EXISTS`, so applying it a second time fails loudly instead of hiding a rollback that never happened,
 * and 002 writes a row before running a statement no schema can run (unless `repair` keeps it to the row). Disposable:
 * the table belongs to no plugin, and every case runs on a database its caller opened fresh.
 */
const migrationBatch = (sql: SqlClient.SqlClient, options: { readonly repair: boolean }): ReadonlyArray<Migration> => [
  {
    id: '001-table',
    run: sql`CREATE TABLE conformance_migrations (id INTEGER PRIMARY KEY, label TEXT)`.pipe(Effect.asVoid),
  },
  {
    id: '002-row',
    run: options.repair
      ? sql`INSERT INTO conformance_migrations (id, label) VALUES (${1}, ${'applied'})`.pipe(Effect.asVoid)
      : sql`INSERT INTO conformance_migrations (id, label) VALUES (${1}, ${'applied'})`.pipe(
          Effect.andThen(sql`INSERT INTO conformance_absent (id) VALUES (${1})`),
          Effect.asVoid,
        ),
  },
]

/**
 * What every driver behind `@maocode/storage` must do the same, because plugins write one SQL dialect and rely on
 * migrations, transactions and value types behaving identically: the SQLite drivers (Node, Bun, Durable Objects), an
 * in-memory driver, or a third party's. Run the cases on each driver and require the same observation from all.
 */
export const sqlStorageCases: ReadonlyArray<StorageCase> = [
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
    name: 'a migration batch that fails partway leaves no DDL and no ledger row',
    run: sql =>
      Effect.gen(function* () {
        const failed = yield* Effect.exit(
          migrate({ plugin: 'conformance-batch', migrations: migrationBatch(sql, { repair: false }) }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        )
        yield* expect(Exit.isFailure(failed), 'a batch whose second migration failed reported that it succeeded')
        // 001 created the table and 002 wrote a row before it failed, so a rollback that missed either would show here.
        const table = yield* Effect.exit(sql`SELECT id, label FROM conformance_migrations`)
        yield* expect(Exit.isFailure(table), "the first migration's table survived the failed batch")
        const ledger = yield* sql<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = ${'conformance-batch'}`
        yield* expect(ledger.length === 0, `the failed batch left ${ledger.length} ledger rows behind (${ledger.map(row => row.id).join(', ')})`)
        return { failed: Exit.isFailure(failed), table: Exit.isSuccess(table), ledger: ledger.length }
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
