import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Context, Effect, Layer, Schema, Scope } from 'effect'
import { SqlClient, type SqlError } from 'effect/sql'

export const Thread = Schema.Struct({ id: Schema.String, title: Schema.String, createdAt: Schema.Number })
export type Thread = typeof Thread.Type

export class ThreadStoreError extends Schema.TaggedError<ThreadStoreError>()('ThreadStoreError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  description: 'List local threads, newest first.',
  input: Schema.Struct({ limit: Schema.optional(Schema.Number) }),
  output: Schema.Array(Thread),
  error: ThreadStoreError,
})

export const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Create a local thread. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.String }),
  output: Thread,
  error: ThreadStoreError,
})

const ThreadRows = Schema.Array(Thread)

const storeError = (databasePath: string) => (cause: unknown) =>
  new ThreadStoreError({
    message: `thread store ${databasePath} failed: ${String(cause)}`,
    hint: 'check that MAO_HOME points to a writable directory, or delete the database file to start fresh',
  })

/** The runtime's SQLite driver, chosen by the entry point (`@effect/sql-sqlite-node` on Node, `@effect/sql-sqlite-bun` on bun). */
export type SqliteLayer = (filename: string) => Layer.Layer<SqlClient.SqlClient, SqlError.SqlError>

const openDatabase = (options: { readonly databasePath: string; readonly sqlite: SqliteLayer }) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(options.sqlite(options.databasePath))
    const sql = Context.get(context, SqlClient.SqlClient)
    yield* sql`CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt INTEGER NOT NULL)`
    return sql
  }).pipe(Effect.mapError(storeError(options.databasePath)))

/** Core threads plugin: SQLite storage (`effect/sql`) opened on first use, closed with the plugin's generation. */
export const makeThreadsPlugin = (options: { readonly databasePath: string; readonly sqlite: SqliteLayer }) =>
  definePlugin({
    id: 'core-threads',
    version: '0.0.0',
    operations: [threadsList, threadsCreate],
    setup: Effect.gen(function* () {
      const pluginScope = yield* Effect.scope
      const database = yield* Effect.cached(Scope.provide(openDatabase(options), pluginScope))
      const failed = storeError(options.databasePath)
      const query = <A, E>(run: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) => Effect.flatMap(database, sql => Effect.mapError(run(sql), failed))
      return [
        contribute(threadsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            query(sql =>
              Effect.flatMap(
                sql`SELECT id, title, createdAt FROM threads ORDER BY createdAt DESC, id DESC LIMIT ${input.limit ?? -1}`,
                Schema.decodeUnknownEffect(ThreadRows),
              ),
            ),
        }),
        contribute(threadsCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            query(sql => {
              const thread: Thread = { id: crypto.randomUUID(), title: input.title, createdAt: Date.now() }
              return Effect.as(sql`INSERT INTO threads (id, title, createdAt) VALUES (${thread.id}, ${thread.title}, ${thread.createdAt})`, thread)
            }),
        }),
      ]
    }),
  })
