import { Effect, Layer } from 'effect'
import { SqlClient, SqlSchema } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { UsageGroup, UsageQuery, UsageStoreError } from './contracts.ts'
import { UsageStore } from './usage-store.ts'

interface Migration {
  readonly id: string
  readonly run: Effect.Effect<void, SqlError, SqlClient.SqlClient>
}

/**
 * Local stand-in for the storage plugin's `migrate`: same `_migrations (plugin, id)` ledger, so switching to the
 * shared helper later keeps already-applied migrations applied.
 */
const migrate = (plugin: string, migrations: ReadonlyArray<Migration>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS _migrations (plugin TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (plugin, id))`
        for (const migration of migrations) {
          const applied = yield* sql`SELECT id FROM _migrations WHERE plugin = ${plugin} AND id = ${migration.id}`
          if (applied.length > 0) continue
          yield* migration.run
          yield* sql`INSERT INTO _migrations (plugin, id) VALUES (${plugin}, ${migration.id})`
        }
      }),
    )
  })

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001_usage_entries',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE usage_entries (
        id INTEGER PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        participant TEXT NOT NULL,
        thread TEXT,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        cost_micros INTEGER NOT NULL,
        measured INTEGER NOT NULL,
        at INTEGER NOT NULL
      )`
      yield* sql`CREATE INDEX usage_entries_at ON usage_entries (at)`
    }),
  },
]

const groupColumns = { participant: 'participant', thread: 'thread', model: 'model' } as const

const toStoreError = (error: { readonly message: string }) =>
  new UsageStoreError({ reason: `usage store query failed: ${error.message}. Check the SQL connection, or provide memoryUsageStore instead.` })

/** Persists usage in any `effect/sql` client (SQLite, Postgres, D1, …). Runs its migrations when the layer builds. */
export const sqlUsageStore: Layer.Layer<UsageStore, SqlError, SqlClient.SqlClient> = Layer.effect(
  UsageStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate('observability', migrations)
    const findGroups = SqlSchema.findAll({
      Request: UsageQuery,
      Result: UsageGroup,
      execute: query => {
        const column = sql.literal(groupColumns[query.groupBy])
        return sql`SELECT ${column} AS "key",
            COUNT(*) AS "calls",
            SUM(input_tokens) AS "inputTokens",
            SUM(output_tokens) AS "outputTokens",
            SUM(cached_tokens) AS "cachedTokens",
            SUM(cost_micros) AS "costMicros",
            SUM(1 - measured) AS "estimatedCalls"
          FROM usage_entries
          WHERE (${query.from ?? null} IS NULL OR at >= ${query.from ?? null})
            AND (${query.to ?? null} IS NULL OR at < ${query.to ?? null})
            AND (${query.participant ?? null} IS NULL OR participant = ${query.participant ?? null})
            AND (${query.thread ?? null} IS NULL OR thread = ${query.thread ?? null})
            AND (${query.model ?? null} IS NULL OR model = ${query.model ?? null})
          GROUP BY ${column}
          ORDER BY ${column}`
      },
    })
    return {
      append: entry =>
        sql`INSERT INTO usage_entries (provider, model, participant, thread, input_tokens, output_tokens, cached_tokens, cost_micros, measured, at)
          VALUES (${entry.provider}, ${entry.model}, ${entry.participant}, ${entry.thread ?? null}, ${entry.inputTokens}, ${entry.outputTokens},
            ${entry.cachedTokens}, ${entry.costMicros}, ${entry.measured ? 1 : 0}, ${entry.at})`.pipe(Effect.asVoid, Effect.mapError(toStoreError)),
      report: query =>
        findGroups(query).pipe(
          Effect.map(groups => ({ groups })),
          Effect.mapError(toStoreError),
        ),
    }
  }),
)
