import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

export interface Migration {
  /** Stable and unique within the plugin; applied migrations are recorded by id, so never rename one. */
  readonly id: string
  readonly run: Effect.Effect<void, SqlError, SqlClient.SqlClient>
}

/** Runs `effect` in one SQLite transaction; a failure or defect rolls everything back. */
export const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError, R | SqlClient.SqlClient> =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => sql.withTransaction(effect))

/**
 * Applies a plugin's pending migrations in order, in one transaction, and records them in `_migrations`. Each plugin
 * owns its migrations, so plugins never coordinate schema changes with each other. Safe to call on every start.
 */
export const migrate = (options: { readonly plugin: string; readonly migrations: ReadonlyArray<Migration> }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE IF NOT EXISTS _migrations (plugin TEXT NOT NULL, id TEXT NOT NULL, applied_at INTEGER NOT NULL, PRIMARY KEY (plugin, id))`
    return yield* transaction(
      Effect.gen(function* () {
        const done = new Set((yield* sql<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = ${options.plugin}`).map(row => row.id))
        const pending = options.migrations.filter(migration => !done.has(migration.id))
        // Migrations depend on the ones before them, so they run strictly in order.
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- order is the point
        for (const migration of pending) {
          yield* migration.run
          yield* sql`INSERT INTO _migrations (plugin, id, applied_at) VALUES (${options.plugin}, ${migration.id}, ${Date.now()})`
        }
        return pending.map(migration => migration.id)
      }),
    )
  }).pipe(Effect.withSpan('storage migrate', { attributes: { plugin: options.plugin } }))
