import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema, Scope } from 'effect'
import type { DatabaseSync } from 'node:sqlite'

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

const openDatabase = (databasePath: string) =>
  Effect.acquireRelease(
    // Imported lazily so commands that never touch threads (e.g. `mao ops`) do not pay for SQLite.
    Effect.tryPromise({
      try: async () => {
        const sqlite = await import('node:sqlite')
        const database = new sqlite.DatabaseSync(databasePath)
        database.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt INTEGER NOT NULL)')
        return database
      },
      catch: storeError(databasePath),
    }),
    database => Effect.sync(() => database.close()),
  )

/** Core threads plugin: node:sqlite storage opened on first use, closed with the plugin's generation. */
export const makeThreadsPlugin = (options: { readonly databasePath: string }) =>
  definePlugin({
    id: 'core-threads',
    version: '0.0.0',
    operations: [threadsList, threadsCreate],
    setup: Effect.gen(function* () {
      const pluginScope = yield* Effect.scope
      const database = yield* Effect.cached(Scope.provide(openDatabase(options.databasePath), pluginScope))
      const query = <A>(run: (database: DatabaseSync) => A) =>
        Effect.flatMap(database, opened => Effect.try({ try: () => run(opened), catch: storeError(options.databasePath) }))
      return [
        contribute(threadsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            query(opened => opened.prepare('SELECT id, title, createdAt FROM threads ORDER BY createdAt DESC, id DESC LIMIT ?').all(input.limit ?? -1)).pipe(
              Effect.flatMap(rows => Effect.mapError(Schema.decodeUnknownEffect(ThreadRows)(rows), storeError(options.databasePath))),
            ),
        }),
        contribute(threadsCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            query(opened => {
              const thread: Thread = { id: crypto.randomUUID(), title: input.title, createdAt: Date.now() }
              opened.prepare('INSERT INTO threads (id, title, createdAt) VALUES (?, ?, ?)').run(thread.id, thread.title, thread.createdAt)
              return thread
            }),
        }),
      ]
    }),
  })
