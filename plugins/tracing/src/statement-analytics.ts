import { defineOperation } from '@notrecode/kernel/operation'
import { type StatementCount, StatementCounts } from '@notrecode/storage/statement-counts'
import { Effect, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** Who sent the statement: the operation it ran for, else the nearest named span, else `unknown`. */
const StatementCaller = Schema.Struct({ caller: Schema.String, calls: Count, totalMs: Schema.Number })

const StatementStats = Schema.Struct({
  /** The SQL with its lists of `?` shortened. Values are bound apart from it and never kept. */
  statement: Schema.String,
  calls: Count,
  /** Rows it answered. The rows it read are not known; `plan` shows whether it walks a table. */
  rows: Count,
  /** Milliseconds inside SQLite, where the server does nothing else: the wait for the connection is not in it. */
  totalMs: Schema.Number,
  meanMs: Schema.Number,
  maxMs: Schema.Number,
  /** By time, the first first: 3, or 20 when `operation` names one. */
  topCallers: Schema.Array(StatementCaller),
  /** The steps SQLite's planner chooses for it now; empty for a statement that has no plan (`BEGIN`, a `PRAGMA`). */
  plan: Schema.Array(Schema.String),
  /** The tables or indexes the plan reads from end to end. Fine for a small table or under a `LIMIT`. */
  scans: Schema.Array(Schema.String),
})

const Ranking = Schema.Literals(['time', 'calls', 'rows', 'slowest'])

const StatementsQuery = Schema.Struct({
  sort: Schema.optionalKey(Ranking).annotate({ description: 'What ranks first: time (all calls together, default), calls, rows or slowest (one call).' }),
  contains: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'Only statements whose SQL holds this text, such as a table name.' }),
  operation: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'Only statements this operation sent, with up to 20 callers each.' }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))).annotate({
    description: 'How many statements to answer. Default 20.',
  }),
})
type StatementsQuery = typeof StatementsQuery.Type

const StatementsAnswer = Schema.Struct({
  statements: Schema.Array(StatementStats),
  /** How many different statements were counted, before the filters. */
  different: Count,
  /** Epoch milliseconds counting began: when this server started, or tracing was turned on. `null` when nothing is counted. */
  countedSince: Schema.NullOr(Count),
})

export const analyticsStatements = defineOperation({
  id: 'analytics.statements',
  kind: 'query',
  exposure: ['default'],
  description:
    'Which SQL statements cost this server most since it started: one row per statement with calls, rows answered, total, mean and slowest time inside SQLite, the operations that sent it (`topCallers`), and the plan SQLite picks for it now with what it reads from end to end (`scans`). Rank with `sort`: time, calls, rows or slowest; `contains` finds a table, `operation` one caller. Use it to see why the server is busy or which query needs an index. Bound values are never kept. Counted in memory by the process that answers, so ask the running server. Needs the tracing plugin with its store, on the Node SQLite driver.',
  input: StatementsQuery,
  output: StatementsAnswer,
})

const weightOf = (sort: typeof Ranking.Type, count: StatementCount) =>
  ({ time: count.totalMs, calls: count.calls, rows: count.rows, slowest: count.maxMs })[sort]

const planned = /^(?:select|insert|update|delete|replace|with)\b/i

/**
 * `SCAN messages`, `SCAN runs USING INDEX …`; not `SCAN CONSTANT ROW` nor a subquery's own rows. A virtual table reads
 * whole only with no constraint (`INDEX 0:`): a full-text search names its words after it, `json_each` its list.
 */
const scanOf = (step: string) => {
  const scanned = /^SCAN (?!CONSTANT ROW|\()(.+)$/.exec(step)?.[1]
  const virtual = scanned === undefined ? null : /^(\S+) VIRTUAL TABLE INDEX (.*)$/.exec(scanned)
  if (virtual === null) return scanned
  return virtual[2] === '0:' ? virtual[1] : undefined
}

/** The plan does not depend on the values, which stay unbound (NULL). A table dropped since then has no plan any more. */
const planOf = (sql: SqlClient.SqlClient, count: StatementCount) =>
  planned.test(count.sent.trim())
    ? sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${count.sent.trim()}`).pipe(
        Effect.map(steps => steps.map(step => step.detail)),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    : Effect.succeed<ReadonlyArray<string>>([])

const toMicro = (millis: number) => Math.round(millis * 1_000) / 1_000

/** `analytics.statements`: the counts this process holds in memory, and a plan for each row it answers. */
export const statementAnalytics = (sql: SqlClient.SqlClient) =>
  Effect.fn('analytics statements')(function* (input: StatementsQuery) {
    const counted = StatementCounts.read(sql)
    if (counted === undefined) return { statements: [], different: 0, countedSince: null }
    const { contains, operation } = input
    const sort = input.sort ?? 'time'
    const chosen = counted.statements
      .filter(count => (contains === undefined || count.statement.includes(contains)) && (operation === undefined || count.callers.has(operation)))
      .toSorted((a, b) => weightOf(sort, b) - weightOf(sort, a))
      .slice(0, input.limit ?? 20)
    const statements = yield* Effect.forEach(chosen, count =>
      Effect.map(planOf(sql, count), plan => ({
        statement: count.statement,
        calls: count.calls,
        rows: count.rows,
        totalMs: toMicro(count.totalMs),
        meanMs: toMicro(count.totalMs / count.calls),
        maxMs: toMicro(count.maxMs),
        topCallers: [...count.callers]
          .toSorted(([, a], [, b]) => b.totalMs - a.totalMs)
          .slice(0, operation === undefined ? 3 : 20)
          .map(([caller, tally]) => ({ caller, calls: tally.calls, totalMs: toMicro(tally.totalMs) })),
        plan,
        scans: plan.flatMap(step => scanOf(step) ?? []),
      })),
    )

    return { statements, different: counted.statements.length, countedSince: counted.since }
  })
