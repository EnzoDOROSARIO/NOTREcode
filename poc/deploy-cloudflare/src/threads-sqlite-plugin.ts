import { contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import type { SqliteDriver, SqlValue } from './sqlite-driver.ts'
import { StorageFailure, type Thread, threadsCreate, threadsList } from './threads-contract.ts'

const ThreadRow = Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.String, created_at: Schema.Number })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))

const migration = `CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`

/**
 * Same contracts and same SQL in every profile; only the driver changes.
 * The driver is closed over because `Plugin.setup` can only require `Scope` (see README: proposed kernel change).
 */
export const makeThreadsSqlitePlugin = (options: { readonly driver: SqliteDriver }): Plugin => {
  const driver = options.driver
  const run = (sql: string, params: ReadonlyArray<SqlValue> = []) =>
    Effect.try({
      try: () => driver.run({ sql, params }),
      catch: cause => new StorageFailure({ adapter: driver.name, message: String(cause) }),
    })
  const query = (sql: string, params: ReadonlyArray<SqlValue>) =>
    Effect.flatMap(run(sql, params), rows =>
      Effect.mapError(decodeRows(rows), cause => new StorageFailure({ adapter: driver.name, message: `unexpected row shape: ${cause.message}` })),
    )

  return definePlugin({
    id: 'threads-sqlite',
    version: '0.0.0',
    operations: [threadsCreate, threadsList],
    setup: Effect.gen(function* () {
      yield* run(migration)
      return [
        contribute(threadsCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const thread: Thread = { id: crypto.randomUUID(), title: input.title, project: input.project, createdAt: Date.now() }
              yield* run('INSERT INTO threads (id, title, project, created_at) VALUES (?, ?, ?, ?)', [
                thread.id,
                thread.title,
                thread.project,
                thread.createdAt,
              ])
              return thread
            }),
        }),
        contribute(threadsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            query('SELECT id, title, project, created_at FROM threads WHERE project = ? ORDER BY created_at, rowid', [input.project]).pipe(
              Effect.map(rows => rows.map(row => ({ id: row.id, title: row.title, project: row.project, createdAt: row.created_at }))),
            ),
        }),
      ]
    }),
  })
}
