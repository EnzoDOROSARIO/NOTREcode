import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { type Migration, migrate } from '@notrecode/storage'
import { Context, Effect, FileSystem, Option, Path } from 'effect'
import { SqlClient, Statement } from 'effect/sql'

/**
 * One statement the counting transformer saw: its compiled SQL, and whether the client had a transaction open while it
 * ran. Every template statement a call executes passes through the transformer, and nothing else does, so the count is
 * what a boot can be held to without a wall clock.
 */
interface Seen {
  readonly sql: string
  readonly inTransaction: boolean
}

/**
 * Records what it saw and hands the statement back unchanged, so the call it watches runs exactly as it would unwatched.
 * `inTransaction` reads the client's own transaction service out of the fiber running the statement, which only
 * `withTransaction` puts there.
 */
const watched =
  (sql: SqlClient.SqlClient, seen: Array<Seen>): Statement.Transformer =>
  (statement, _constructor, fiber) =>
    Effect.sync(() => {
      seen.push({
        sql: statement.compile()[0],
        inTransaction: Option.isSome(Context.getOption(fiber.context, sql.transactionService)),
      })
      return statement
    })

/** A fresh database file per test: the ledger the warm path skips is per client, so a shared file would hide it. */
const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'warm.db')
})

const notes = (sql: SqlClient.SqlClient): ReadonlyArray<Migration> => [
  { id: '001-notes', run: Effect.asVoid(sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`) },
]

describe('storage migrate', () => {
  it.effect('a warm migrate reads the ledger once, outside a transaction', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* migrate({ plugin: 'notes', migrations: notes(sql) })
        const seen: Array<Seen> = []
        const applied = yield* migrate({ plugin: 'notes', migrations: notes(sql) }).pipe(
          Effect.provideService(Statement.CurrentTransformer, watched(sql, seen)),
        )
        assert.deepStrictEqual(applied, [])
        assert.lengthOf(seen, 1, `a warm migrate ran ${seen.length} statements (${seen.map(entry => entry.sql).join('; ')})`)
        assert.match(seen[0]?.sql ?? '', /^SELECT id FROM _migrations/)
        assert.isFalse(seen[0]?.inTransaction ?? true, 'a migrate with nothing pending still opened a transaction')
      }).pipe(Effect.provide(SqliteClient.layer({ filename })))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('one new migration runs inside a transaction and is recorded', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* migrate({ plugin: 'notes', migrations: notes(sql) })
        const seen: Array<Seen> = []
        const applied = yield* migrate({
          plugin: 'notes',
          migrations: [...notes(sql), { id: '002-tags', run: Effect.asVoid(sql`CREATE TABLE tags (tag TEXT NOT NULL)`) }],
        }).pipe(Effect.provideService(Statement.CurrentTransformer, watched(sql, seen)))
        assert.deepStrictEqual(applied, ['002-tags'])
        // The check before the transaction reads, and reads outside one; everything it finds pending is written inside.
        const outside = seen.filter(entry => !entry.inTransaction).map(entry => entry.sql)
        assert.lengthOf(outside, 1, `the statements outside the transaction were ${outside.join('; ') || 'none'}`)
        assert.match(outside[0] ?? '', /^SELECT id FROM _migrations/)
        const inside = seen.filter(entry => entry.inTransaction).map(entry => entry.sql)
        assert.match(inside.join('; '), /CREATE TABLE tags/)
        assert.match(inside.join('; '), /^INSERT INTO _migrations|; INSERT INTO _migrations/)
        const ledger = yield* sql<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = ${'notes'} ORDER BY id`
        assert.deepStrictEqual(
          ledger.map(row => row.id),
          ['001-notes', '002-tags'],
        )
      }).pipe(Effect.provide(SqliteClient.layer({ filename })))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the ledger is created once per client, so a reopened database creates it again', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const opened = yield* SqlClient.SqlClient
        yield* migrate({ plugin: 'notes', migrations: notes(opened) })
        const seen: Array<Seen> = []
        // The same file, opened again: another client, which knows nothing about the ledger the first one created.
        const applied = yield* Effect.gen(function* () {
          const reopened = yield* SqlClient.SqlClient
          return yield* migrate({ plugin: 'notes', migrations: notes(reopened) }).pipe(
            Effect.provideService(Statement.CurrentTransformer, watched(reopened, seen)),
          )
        }).pipe(Effect.provide(SqliteClient.layer({ filename })))
        assert.deepStrictEqual(applied, [])
        assert.deepStrictEqual(
          seen.map(entry => entry.sql.split(' ').slice(0, 3).join(' ')),
          ['CREATE TABLE IF', 'SELECT id FROM'],
          `a client other than the one that created the ledger ran ${seen.map(entry => entry.sql).join('; ') || 'nothing'}`,
        )
        assert.isFalse(
          seen.some(entry => entry.inTransaction),
          'a migrate with nothing pending still opened a transaction',
        )
      }).pipe(Effect.provide(SqliteClient.layer({ filename })))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
