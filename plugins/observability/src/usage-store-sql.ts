import { Effect, Layer, Schema } from 'effect'
import { SqlClient, SqlSchema } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { type Migration, migrate } from '@notrecode/storage'
import { type UsageEntry, UsageGroup, UsageOutcome, UsagePurpose, UsageQuery, UsageStoreError } from '@notrecode/runtime-contracts/usage'
import type { UsageRequestsQuery } from './usage-contracts.ts'
import { defaultRequestsLimit, type ImportedUsageEntry, UsageStore } from './usage-store.ts'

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
  {
    id: '005_usage_request_outcome',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Rows already written answered (no recorder wrote a failure before) and were never timed: null stays unknown.
      yield* sql`ALTER TABLE usage_entries ADD COLUMN purpose TEXT`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN outcome TEXT NOT NULL DEFAULT 'succeeded'`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN duration_ms INTEGER`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN ttft_ms INTEGER`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN reason TEXT`
    }),
  },
  {
    id: '008_usage_reasoning_tokens',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Rows written before this column reported no reasoning apart from their output: 0 is what they meant.
      yield* sql`ALTER TABLE usage_entries ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0`
    }),
  },
  {
    id: '009_usage_import_key',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Rows recorded live keep null: they came from no import, and a rerun of an import must never match them.
      yield* sql`ALTER TABLE usage_entries ADD COLUMN source TEXT`
      yield* sql`ALTER TABLE usage_entries ADD COLUMN source_id TEXT`
      yield* sql`CREATE UNIQUE INDEX usage_entries_by_source ON usage_entries (source, source_id) WHERE source IS NOT NULL`
    }),
  },
]

/** One `usage_entries` row as SQL answers it: `measured` is 0 or 1, and a column written before 005 may be null. */
const EntryRow = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  participant: Schema.String,
  thread: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  costMicros: Schema.Number,
  measured: Schema.Number,
  purpose: Schema.NullOr(UsagePurpose),
  outcome: UsageOutcome,
  durationMs: Schema.NullOr(Schema.Number),
  ttftMs: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
  at: Schema.Number,
})

const entryOf = (row: typeof EntryRow.Type): UsageEntry => {
  const entry: UsageEntry = {
    provider: row.provider,
    model: row.model,
    participant: row.participant,
    account: row.account,
    project: row.project,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedTokens: row.cachedTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    reasoningTokens: row.reasoningTokens,
    costMicros: row.costMicros,
    measured: row.measured === 1,
    purpose: row.purpose,
    outcome: row.outcome,
    durationMs: row.durationMs,
    ttftMs: row.ttftMs,
    reason: row.reason,
    at: row.at,
  }
  return row.thread === null ? entry : { ...entry, thread: row.thread }
}

const entryColumns = `provider, model, participant, thread, account, project, input_tokens AS "inputTokens", output_tokens AS "outputTokens",
  cached_tokens AS "cachedTokens", cache_write_tokens AS "cacheWriteTokens", reasoning_tokens AS "reasoningTokens", cost_micros AS "costMicros", measured, purpose, outcome,
  duration_ms AS "durationMs", ttft_ms AS "ttftMs", reason, at`

const OutcomeCount = Schema.Struct({ outcome: UsageOutcome, count: Schema.Number })

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(EntryRow))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(OutcomeCount))

const UsageCallRow = Schema.Struct({ account: Schema.NullOr(Schema.String), provider: Schema.String, model: Schema.String, at: Schema.Number })

const TimingRow = Schema.Struct({
  timedCalls: Schema.Number,
  durationMs: Schema.Number,
  ttftCalls: Schema.Number,
  ttftMs: Schema.Number,
  decodeMs: Schema.Number,
  decodeTokens: Schema.Number,
})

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

/** Splits a batch into statements under SQLite's 999-parameter default: 21 columns × 40 rows. */
const chunkOf = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const chunks: Array<ReadonlyArray<A>> = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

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
            SUM(reasoning_tokens) AS "reasoningTokens",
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
    // Portable aggregates (no `MAX(a, b)`, which Postgres spells `GREATEST`): the same sums the memory store folds.
    const findTiming = SqlSchema.findAll({
      Request: Schema.Struct({ thread: Schema.String }),
      Result: TimingRow,
      execute: query =>
        sql`SELECT COUNT(duration_ms) AS "timedCalls",
            COALESCE(SUM(duration_ms), 0) AS "durationMs",
            COUNT(ttft_ms) AS "ttftCalls",
            COALESCE(SUM(ttft_ms), 0) AS "ttftMs",
            COALESCE(SUM(CASE WHEN duration_ms IS NULL OR output_tokens = 0 THEN 0
              WHEN duration_ms > COALESCE(ttft_ms, 0) THEN duration_ms - COALESCE(ttft_ms, 0) ELSE 0 END), 0) AS "decodeMs",
            COALESCE(SUM(CASE WHEN duration_ms IS NULL THEN 0 ELSE output_tokens END), 0) AS "decodeTokens"
          FROM usage_entries WHERE thread = ${query.thread}`,
    })
    /** The request log's filters, outcome aside, as one `WHERE`: the page and the per-outcome counts share it. */
    const requestFilter = (query: UsageRequestsQuery) => {
      const search = query.search?.trim().toLowerCase() ?? ''
      const like = `%${search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
      return sql`(${query.from ?? null} IS NULL OR at >= ${query.from ?? null})
        AND (${query.to ?? null} IS NULL OR at < ${query.to ?? null})
        AND (${query.purpose ?? null} IS NULL OR COALESCE(purpose, 'other') = ${query.purpose ?? null})
        AND (${query.thread ?? null} IS NULL OR thread = ${query.thread ?? null})
        AND (${search} = '' OR LOWER(model) LIKE ${like} ESCAPE '\\' OR LOWER(provider) LIKE ${like} ESCAPE '\\'
          OR LOWER(COALESCE(account, '')) LIKE ${like} ESCAPE '\\' OR LOWER(COALESCE(project, '')) LIKE ${like} ESCAPE '\\')`
    }
    const findRequests = (query: UsageRequestsQuery) =>
      sql`SELECT ${sql.literal(entryColumns)} FROM usage_entries
          WHERE ${requestFilter(query)} AND (${query.outcome ?? null} IS NULL OR outcome = ${query.outcome ?? null})
          ORDER BY at DESC, id DESC LIMIT ${query.limit ?? defaultRequestsLimit} OFFSET ${query.offset ?? 0}`.pipe(Effect.flatMap(decodeRows))
    const countOutcomes = (query: UsageRequestsQuery) =>
      sql`SELECT outcome, COUNT(*) AS "count" FROM usage_entries WHERE ${requestFilter(query)} GROUP BY outcome`.pipe(Effect.flatMap(decodeCounts))
    return {
      entries: query =>
        sql`SELECT ${sql.literal(entryColumns)} FROM usage_entries
          WHERE at >= ${query.from} AND at < ${query.to} AND (${query.purpose ?? null} IS NULL OR COALESCE(purpose, 'other') = ${query.purpose ?? null})`.pipe(
          Effect.flatMap(decodeRows),
          Effect.map(rows => rows.map(entryOf)),
          Effect.mapError(toStoreError),
        ),
      requests: query =>
        Effect.all([findRequests(query), countOutcomes(query)], { concurrency: 1 }).pipe(
          Effect.map(([rows, counts]) => {
            const outcomes = { succeeded: 0, failed: 0, aborted: 0 }
            for (const count of counts) outcomes[count.outcome] = count.count
            return { requests: rows.map(entryOf), total: outcomes.succeeded + outcomes.failed + outcomes.aborted, outcomes }
          }),
          Effect.mapError(toStoreError),
        ),
      calls: query => findCalls(query).pipe(Effect.mapError(toStoreError)),
      timing: query =>
        findTiming(query).pipe(
          Effect.map(rows => rows[0] ?? { timedCalls: 0, durationMs: 0, ttftCalls: 0, ttftMs: 0, decodeMs: 0, decodeTokens: 0 }),
          Effect.mapError(toStoreError),
        ),
      append: entry =>
        sql`INSERT INTO usage_entries (provider, model, participant, thread, account, project, input_tokens, output_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, cost_micros, measured,
            purpose, outcome, duration_ms, ttft_ms, reason, at)
          VALUES (${entry.provider}, ${entry.model}, ${entry.participant}, ${entry.thread ?? null}, ${entry.account}, ${entry.project}, ${entry.inputTokens}, ${entry.outputTokens},
            ${entry.cachedTokens}, ${entry.cacheWriteTokens}, ${entry.reasoningTokens}, ${entry.costMicros}, ${entry.measured ? 1 : 0}, ${entry.purpose}, ${entry.outcome}, ${entry.durationMs},
            ${entry.ttftMs}, ${entry.reason}, ${entry.at})`.pipe(Effect.asVoid, Effect.mapError(toStoreError)),
      importEntries: input =>
        Effect.gen(function* () {
          const known = yield* sql<{ readonly source_id: string }>`SELECT source_id FROM usage_entries WHERE source = ${input.source} AND source_id IS NOT NULL`
          const taken = new Set(known.map(row => row.source_id))
          const fresh: Array<ImportedUsageEntry> = []
          for (const each of input.entries) {
            if (taken.has(each.sourceId)) continue
            taken.add(each.sourceId)
            fresh.push(each)
          }
          if (input.dryRun === true) return { imported: fresh.length, skipped: input.entries.length - fresh.length }
          const tupleOf = (row: ImportedUsageEntry) =>
            sql`(${row.entry.provider}, ${row.entry.model}, ${row.entry.participant}, ${row.entry.thread ?? null}, ${row.entry.account}, ${row.entry.project},
              ${row.entry.inputTokens}, ${row.entry.outputTokens}, ${row.entry.cachedTokens}, ${row.entry.cacheWriteTokens}, ${row.entry.reasoningTokens},
              ${row.entry.costMicros}, ${row.entry.measured ? 1 : 0}, ${row.entry.purpose}, ${row.entry.outcome}, ${row.entry.durationMs}, ${row.entry.ttftMs},
              ${row.entry.reason}, ${row.entry.at}, ${input.source}, ${row.sourceId})`
          yield* sql.withTransaction(
            Effect.forEach(
              chunkOf(fresh, 40),
              rows =>
                sql`INSERT INTO usage_entries (provider, model, participant, thread, account, project, input_tokens, output_tokens, cached_tokens, cache_write_tokens,
                  reasoning_tokens, cost_micros, measured, purpose, outcome, duration_ms, ttft_ms, reason, at, source, source_id)
                VALUES ${sql.csv(rows.map(tupleOf))} ON CONFLICT DO NOTHING`,
            ),
          )

          return { imported: fresh.length, skipped: input.entries.length - fresh.length }
        }).pipe(Effect.mapError(toStoreError)),
      report: query =>
        findGroups(query).pipe(
          Effect.map(groups => ({ groups })),
          Effect.mapError(toStoreError),
        ),
    }
  }),
)
