import { Effect, Layer, Schema } from 'effect'
import { SqlClient, SqlSchema } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { type Migration, migrate } from '@maocode/storage'
import { UsageGroup, UsageQuery, UsageStoreError } from './contracts.ts'
import { UsageStore } from './usage-store.ts'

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
  {
    id: '002_usage_cache_writes',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Rows already written keep 0: no provider recorded a write before this column existed.
      yield* sql`ALTER TABLE usage_entries ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0`
    }),
  },
  {
    id: '003_usage_account_project',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Existing rows keep null: no recorder reported who paid or which project before these columns existed, and a
      // guessed value would put someone's cost on the wrong account.
      yield* sql`ALTER TABLE usage_entries ADD COLUMN account TEXT`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN project TEXT`
      yield* sql`CREATE INDEX usage_entries_provider ON usage_entries (provider)`
      yield* sql`CREATE INDEX usage_entries_account ON usage_entries (account)`
      yield* sql`CREATE INDEX usage_entries_project ON usage_entries (project)`
    }),
  },
  {
    id: '004_usage_thread_at',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // A thread's route list reads its calls in time order: one index walk instead of a scan of every thread's usage.
      yield* sql`CREATE INDEX usage_entries_thread_at ON usage_entries (thread, at)`
    }),
  },
]

const UsageCallRow = Schema.Struct({ account: Schema.NullOr(Schema.String), provider: Schema.String, model: Schema.String, at: Schema.Number })

const groupColumns = {
  participant: 'participant',
  thread: 'thread',
  model: 'model',
  provider: 'provider',
  account: 'account',
  project: 'project',
} as const

/**
 * The `SELECT` expression a group key comes from. A column groups on itself; `hour` has no column, so it is integer
 * division to the hour's start, cast so every store answers text — SQLite, Postgres and D1 all divide integers the
 * same way and none of them needs `strftime`, which D1 lacks. Epoch milliseconds are 13 digits, so text order is time
 * order, the same order the memory store's sorted keys take.
 */
const hourExpression = 'CAST((at / 3600000) * 3600000 AS TEXT)'

const toStoreError = (error: { readonly message: string }) =>
  new UsageStoreError({ reason: `usage store query failed: ${error.message}. Check the SQL connection, or provide memoryUsageStore instead.` })

/** Persists usage in any `effect/sql` client (SQLite, Postgres, D1, …). Runs its migrations when the layer builds. */
export const sqlUsageStore: Layer.Layer<UsageStore, SqlError, SqlClient.SqlClient> = Layer.effect(
  UsageStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'observability', migrations })
    const groupExpression = (groupBy: UsageQuery['groupBy']) => (groupBy === 'hour' ? sql.literal(hourExpression) : sql.literal(groupColumns[groupBy]))
    const findGroups = SqlSchema.findAll({
      Request: UsageQuery,
      Result: UsageGroup,
      execute: query => {
        const column = groupExpression(query.groupBy)
        return sql`SELECT ${column} AS "key",
            COUNT(*) AS "calls",
            SUM(input_tokens) AS "inputTokens",
            SUM(output_tokens) AS "outputTokens",
            SUM(cached_tokens) AS "cachedTokens",
            SUM(cache_write_tokens) AS "cacheWriteTokens",
            SUM(cost_micros) AS "costMicros",
            SUM(1 - measured) AS "estimatedCalls"
          FROM usage_entries
          WHERE (${query.from ?? null} IS NULL OR at >= ${query.from ?? null})
            AND (${query.to ?? null} IS NULL OR at < ${query.to ?? null})
            AND (${query.participant ?? null} IS NULL OR participant = ${query.participant ?? null})
            AND (${query.thread ?? null} IS NULL OR thread = ${query.thread ?? null})
            AND (${query.model ?? null} IS NULL OR model = ${query.model ?? null})
            AND (${query.provider ?? null} IS NULL OR provider = ${query.provider ?? null})
            AND (${query.account ?? null} IS NULL OR account = ${query.account ?? null})
            AND (${query.project ?? null} IS NULL OR project = ${query.project ?? null})
          GROUP BY ${column}
          ORDER BY ${column}`
      },
    })
    const findCalls = SqlSchema.findAll({
      Request: Schema.Struct({ thread: Schema.String, limit: Schema.Number }),
      Result: UsageCallRow,
      execute: query =>
        sql`SELECT account, provider, model, at FROM (
            SELECT account, provider, model, at, id FROM usage_entries WHERE thread = ${query.thread} ORDER BY at DESC, id DESC LIMIT ${query.limit}
          ) ORDER BY at ASC, id ASC`,
    })
    return {
      calls: query => findCalls(query).pipe(Effect.mapError(toStoreError)),
      append: entry =>
        sql`INSERT INTO usage_entries (provider, model, participant, thread, account, project, input_tokens, output_tokens, cached_tokens, cache_write_tokens, cost_micros, measured, at)
          VALUES (${entry.provider}, ${entry.model}, ${entry.participant}, ${entry.thread ?? null}, ${entry.account}, ${entry.project}, ${entry.inputTokens}, ${entry.outputTokens},
            ${entry.cachedTokens}, ${entry.cacheWriteTokens}, ${entry.costMicros}, ${entry.measured ? 1 : 0}, ${entry.at})`.pipe(
          Effect.asVoid,
          Effect.mapError(toStoreError),
        ),
      report: query =>
        findGroups(query).pipe(
          Effect.map(groups => ({ groups })),
          Effect.mapError(toStoreError),
        ),
    }
  }),
)
