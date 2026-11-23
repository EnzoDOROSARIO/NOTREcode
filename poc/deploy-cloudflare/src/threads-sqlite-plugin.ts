import { contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import type { SqlClient, SqlError } from 'effect/sql'
import { StorageFailure, type Thread, threadsCreate, threadsList } from './threads-contract.ts'

const ThreadRow = Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.String, created_at: Schema.Number })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))

/**
 * Same contracts and same SQL in every profile; only the `SqlClient` layer changes (`@effect/sql-sqlite-node` on a VPS,
 * `@effect/sql-sqlite-do` in a Durable Object). The client is closed over because `Plugin.setup` can only require `Scope`
 * (see README: proposed kernel change). `adapter` names the profile in `StorageFailure`.
 */
export const makeThreadsSqlitePlugin = (options: { readonly sql: SqlClient.SqlClient; readonly adapter: string }): Plugin => {
  const sql = options.sql
  const storageFailure = (error: SqlError.SqlError) => new StorageFailure({ adapter: options.adapter, message: error.message })

  return definePlugin({
    id: 'threads-sqlite',
    version: '0.0.0',
    operations: [threadsCreate, threadsList],
    setup: Effect.gen(function* () {
      yield* sql`CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        project TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`.pipe(Effect.mapError(storageFailure))
      return [
        contribute(threadsCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const thread: Thread = { id: crypto.randomUUID(), title: input.title, project: input.project, createdAt: Date.now() }
              yield* sql`INSERT INTO threads (id, title, project, created_at) VALUES (${thread.id}, ${thread.title}, ${thread.project}, ${thread.createdAt})`.pipe(
                Effect.mapError(storageFailure),
              )
              return thread
            }),
        }),
        contribute(threadsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            sql`SELECT id, title, project, created_at FROM threads WHERE project = ${input.project} ORDER BY created_at, rowid`.pipe(
              Effect.mapError(storageFailure),
              Effect.flatMap(rows =>
                Effect.mapError(decodeRows(rows), cause => new StorageFailure({ adapter: options.adapter, message: `unexpected row shape: ${cause.message}` })),
              ),
              Effect.map(rows => rows.map(row => ({ id: row.id, title: row.title, project: row.project, createdAt: row.created_at }))),
            ),
        }),
      ]
    }),
  })
}
