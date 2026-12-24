import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { sqlUsageStore } from '../src/usage-store-sql.ts'
import { UsageStore } from '../src/usage-store.ts'
import { UsageThreadSums } from '../src/usage-thread-sums.ts'
import { beforeOutputMs } from './before-output-ms.ts'

const sqlite = SqliteClient.layer({ filename: ':memory:' })
const threads = ['th-0', 'th-1', 'th-2', 'th-none']

/** One call every ten minutes from id `first` on, over three threads and none. */
const record = (first: number, count: number) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    sql => sql`WITH RECURSIVE n(i) AS (SELECT ${first} UNION ALL SELECT i + 1 FROM n WHERE i < ${first + count - 1})
      INSERT INTO usage_entries (id, provider, model, participant, thread, input_tokens, output_tokens, cached_tokens, cost_micros, measured, duration_ms, output_ms, at)
      SELECT i, 'anthropic', CASE i % 5 WHEN 0 THEN 'haiku' ELSE 'opus' END, 'agent:a', CASE i % 4 WHEN 3 THEN NULL ELSE 'th-' || CAST(i % 4 AS INTEGER) END,
        i, i % 7, i % 11, i % 13, i % 2, i, CASE i % 3 WHEN 0 THEN NULL ELSE i + 1 END, i * 600000 FROM n`,
  )

/** Each thread's figures from its calls, beside what the store answers. */
const assertRight = Effect.gen(function* () {
  const store = yield* UsageStore
  const sql = yield* SqlClient.SqlClient
  for (const thread of threads) {
    const [calls] = yield* sql<{
      readonly calls: number
      readonly inputTokens: number
      readonly costMicros: number
      readonly outputMs: number
      readonly outputTokens: number
    }>`SELECT COUNT(*) AS "calls", COALESCE(SUM(input_tokens), 0) AS "inputTokens", COALESCE(SUM(cost_micros), 0) AS "costMicros",
      COALESCE(SUM(iif(output_tokens > 0, output_ms, 0)), 0) AS "outputMs", COALESCE(SUM(iif(output_ms IS NULL, 0, output_tokens)), 0) AS "outputTokens" FROM usage_entries WHERE thread = ${thread}`
    assert.isDefined(calls)
    const { outputMs, outputTokens, ...sums } = calls
    const [group] = (yield* store.report({ groupBy: 'thread', thread })).groups
    if (calls.calls === 0) assert.isUndefined(group)
    else assert.deepInclude(group, { key: thread, ...sums })
    const timing = yield* store.timing({ thread })
    assert.deepInclude(timing, { outputMs, outputTokens })
  }
})

/** An installation with 300 calls, stored before the threads were added up and before a call said how long the model wrote. */
const withoutThreadSums = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* Effect.scoped(Layer.build(Layer.fresh(sqlUsageStore)))
  yield* record(1, 300)
  yield* beforeOutputMs
  for (const name of ['usage_thread_sums', 'usage_thread_sums_fill']) yield* sql`DROP TABLE ${sql(name)}`
  yield* sql`DELETE FROM _migrations WHERE id = '021_usage_thread_sums'`
})
const reached = Effect.flatMap(SqlClient.SqlClient, sql => sql<{ readonly thread: string }>`SELECT thread FROM usage_thread_sums_fill`)

describe("the kept sums of a thread's calls", () => {
  it.effect('equal its calls as they are recorded, and when hours are taken away or counted again', () =>
    Effect.gen(function* () {
      yield* record(1, 60)
      yield* assertRight
      yield* record(61, 30)
      yield* assertRight
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE usage_hours SET calls = calls + 5 WHERE thread = 'th-1' AND at = 3600000`
      yield* sql`UPDATE usage_hours SET calls = calls - 5 WHERE thread = 'th-1' AND at = 3600000`
      yield* assertRight
      yield* sql`DELETE FROM usage_hours WHERE thread = 'th-1'`
      assert.isEmpty((yield* Effect.flatMap(UsageStore, store => store.report({ groupBy: 'thread', thread: 'th-1' }))).groups)
    }).pipe(Effect.provide(Layer.provideMerge(sqlUsageStore, sqlite))),
  )

  it.effect('are made after the start: every answer is right before, halfway, after a stop, and with calls stored meanwhile', () =>
    Effect.gen(function* () {
      yield* withoutThreadSums
      const context = yield* Layer.build(Layer.fresh(sqlUsageStore))
      yield* Effect.provide(assertRight, context)
      assert.strictEqual((yield* reached)[0]?.thread, '')

      const building = yield* Effect.forkChild(UsageThreadSums.build({ pause: '25 millis' }))
      while ((yield* reached)[0]?.thread !== 'th-1') yield* TestClock.adjust('25 millis')
      yield* Fiber.interrupt(building)
      yield* Effect.provide(assertRight, context)
      // Calls in hours on both sides of the place reached, and in new hours.
      yield* Effect.flatMap(
        SqlClient.SqlClient,
        sql => sql`INSERT INTO usage_entries (provider, model, participant, thread, input_tokens, output_tokens, cached_tokens, cost_micros, measured, duration_ms, output_ms, at)
          SELECT 'anthropic', model, 'agent:a', thread, 7, 7, 7, 7, 1, 7, 5, at + 1 FROM usage_entries WHERE id % 9 = 0`,
      )
      yield* record(1000, 40)
      yield* Effect.provide(assertRight, context)

      const rest = yield* Effect.forkChild(UsageThreadSums.build({ pause: '25 millis' }))
      while (rest.pollUnsafe() === undefined) yield* TestClock.adjust('1 second')
      yield* Fiber.join(rest)
      assert.isEmpty(yield* reached)
      yield* Effect.provide(assertRight, context)
      yield* record(2000, 8)
      yield* Effect.provide(assertRight, context)
    }).pipe(Effect.scoped, Effect.provide(sqlite)),
  )
})
