/**
 * Trimmed port of `@effect/sql-sqlite-node` SqliteClient (effect 4.1.0, MIT, packages/sql/sqlite-node/src/SqliteClient.ts):
 * the package is not installed here, and it is a thin layer over `node:sqlite`. Dropped: statement cache TTL,
 * backup, extensions, name transforms. Kept: one serialized connection, WAL, the sqlite transaction acquirers.
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { Effect, Layer, Semaphore, Stream } from 'effect'
import { Reactivity } from 'effect/reactivity'
import { SqlClient, type SqlConnection, SqlError, Statement } from 'effect/sql'

const failure = (operation: string) => (cause: unknown) =>
  new SqlError.SqlError({ reason: SqlError.classifySqliteError(cause, { message: `sqlite ${operation} failed`, operation }) })

const params = (values: ReadonlyArray<unknown>): Array<SQLInputValue> =>
  values.map(value => (value === undefined || value === null ? null : typeof value === 'boolean' ? Number(value) : (value as SQLInputValue)))

const make = (filename: string) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(Effect.try({ try: () => new DatabaseSync(filename), catch: failure('open') }), opened =>
      Effect.sync(() => opened.close()),
    )
    yield* Effect.try({ try: () => database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;'), catch: failure('configure') })
    const cache = new Map<string, StatementSync>()
    const prepare = (sql: string) =>
      Effect.try({
        try: () => {
          const cached = cache.get(sql)
          if (cached) return cached
          const statement = database.prepare(sql)
          cache.set(sql, statement)
          return statement
        },
        catch: failure('prepare'),
      })
    const run = (sql: string, values: ReadonlyArray<unknown>, raw: boolean) =>
      Effect.flatMap(prepare(sql), statement =>
        Effect.try({
          try: (): ReadonlyArray<unknown> => {
            if (!raw || statement.columns().length > 0) return statement.all(...params(values))
            const result = statement.run(...params(values))
            return [{ changes: result.changes, lastInsertRowid: result.lastInsertRowid }]
          },
          catch: failure('execute'),
        }),
      )
    const runValues = (sql: string, values: ReadonlyArray<unknown>) =>
      Effect.flatMap(prepare(sql), statement =>
        Effect.try({
          // Object rows keep column order; only duplicate column names would collapse, which the cluster queries do not use.
          try: () => statement.all(...params(values)).map(row => Object.values(row)),
          catch: failure('execute'),
        }),
      )
    const connection: SqlConnection.Connection & { readonly isTransaction: () => boolean } = {
      isTransaction: () => database.isTransaction,
      execute: (sql, values, transformRows) => Effect.map(run(sql, values, false), rows => (transformRows ? transformRows(rows as Array<object>) : rows)),
      executeRaw: (sql, values) => Effect.map(run(sql, values, true), rows => rows[0]),
      executeValues: runValues,
      executeValuesUnprepared: runValues,
      executeUnprepared: (sql, values, transformRows) =>
        Effect.map(run(sql, values, false), rows => (transformRows ? transformRows(rows as Array<object>) : rows)),
      executeStream: () => Stream.die('executeStream not implemented'),
    }
    const acquirers = SqlClient.makeSqliteAcquirers({
      connection: Effect.succeed(connection),
      semaphore: yield* Semaphore.make(1),
      isTransaction: held => held.isTransaction(),
    })
    return yield* SqlClient.make({
      driver: 'sqlite-node',
      acquirer: acquirers.acquirer,
      borrower: acquirers.borrower,
      transactionAcquirer: acquirers.transactionAcquirer,
      onCommitFailure: acquirers.onCommitFailure,
      isTransaction: acquirers.isTransaction,
      compiler: Statement.makeCompilerSqlite(),
      releaseSavepoint: name => `RELEASE SAVEPOINT ${name}`,
      beginTransaction: 'BEGIN IMMEDIATE',
      spanAttributes: [['db.system.name', 'sqlite']],
    })
  })

export const sqliteLayer = (filename: string): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.effect(SqlClient.SqlClient, make(filename)).pipe(Layer.provide(Reactivity.layer))
