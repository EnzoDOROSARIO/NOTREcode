import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import type { UsageEntry, UsageStoreError } from '@notrecode/runtime-contracts/usage'
import { Effect, Layer, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { UsageRequestsQuery } from '../src/usage-contracts.ts'
import { sqlUsageStore } from '../src/usage-store-sql.ts'
import { memoryUsageStore, UsageStore, type UsageStoreShape } from '../src/usage-store.ts'

/**
 * 2026-12-19: `usage.thread` on ae2be877 took 1.9 s cold. Its report wrapped every filter as `(? IS NULL OR thread = ?)`,
 * which the planner cannot narrow with an index, so it scanned all 721k usage entries for one thread's handful.
 */
const sqlite = SqliteClient.layer({ filename: ':memory:' })

/** The plan of each statement a read sends to the usage tables. */
const plansOf = (read: (store: UsageStoreShape) => Effect.Effect<unknown, UsageStoreError>) =>
  Effect.gen(function* () {
    const statements: Array<string> = []
    const recording = Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        const attribute = span.attribute.bind(span)
        span.attribute = (key, value) => {
          if (key === 'db.query.text' && typeof value === 'string' && value.includes('FROM usage_')) statements.push(value)
          attribute(key, value)
        }
        return span
      },
    })
    const store = yield* UsageStore
    yield* read(store).pipe(Effect.provideService(Tracer.Tracer, recording))
    assert.isNotEmpty(statements)
    const sql = yield* SqlClient.SqlClient

    return yield* Effect.forEach(statements, statement => {
      const parameters = Array.from({ length: statement.split('?').length - 1 }, () => 'th-1')
      return Effect.map(sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statement}`, parameters), plan => plan.map(step => step.detail))
    })
  }).pipe(Effect.provide(Layer.provideMerge(sqlUsageStore, sqlite)))
const planOf = (groupBy: 'thread' | 'run') =>
  Effect.map(
    plansOf(store => store.report({ groupBy, thread: 'th-1' })),
    plans => plans[0] ?? [],
  )

describe('a usage report filtered by one thread', () => {
  // What a plan's meter asks: the tokens of each run of the plan's thread.
  it.effect('grouped by run, finds its calls by the thread, not in the whole table', () =>
    Effect.gen(function* () {
      const plan = yield* planOf('run')
      assert.isTrue(
        plan.some(step => step.startsWith('SEARCH usage_entries USING') && step.includes('(thread=?')),
        plan.join('\n'),
      )
    }),
  )

  // 2026-12-24, live: summing a thread's calls took up to 1.1 s of the server's one thread. The context meter of an opening
  // thread and the thread's usage both ask for it.
  it.effect('for the whole thread, reads the one row of its kept sums and its archived hours, and none of its calls', () =>
    Effect.gen(function* () {
      const plan = yield* planOf('thread')
      assert.deepStrictEqual(
        plan.filter(step => /(?:SEARCH|SCAN) usage_/u.test(step) && !step.includes('usage_archive_segments')),
        ['SEARCH usage_thread_totals USING PRIMARY KEY (thread=?)', 'SEARCH usage_archived_hours USING INDEX usage_archived_hours_thread (thread=?)'],
      )
    }),
  )

  it.effect('keeps no index of the calls by run, which each recorded call would have to write', () =>
    Effect.gen(function* () {
      yield* UsageStore
      const sql = yield* SqlClient.SqlClient
      const indexes = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_index_list('usage_entries')`
      assert.notInclude(
        indexes.map(index => index.name),
        'usage_entries_run',
      )
    }).pipe(Effect.provide(Layer.provideMerge(sqlUsageStore, sqlite))),
  )
})

const usageCall = (over: Partial<UsageEntry>): UsageEntry => ({
  provider: 'anthropic',
  model: 'opus',
  participant: 'agent:a',
  thread: 'th-1',
  account: 'work',
  project: '/a',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 60,
  cacheWriteTokens: 5,
  reasoningTokens: 3,
  costMicros: 1000,
  measured: true,
  purpose: 'agent',
  outcome: 'succeeded',
  durationMs: 900,
  ttftMs: 200,
  reason: null,
  at: 1,
  ...over,
})

describe('a page of the request log', () => {
  // 2026-12-25, live: the counts per outcome of one account read every stored call, 1.6 s of the server's one thread.
  it.effect('counts by the index of the filter it was given, and never sorts its rows', () =>
    Effect.gen(function* () {
      const plans = yield* Effect.forEach([{ account: 'work' }, { thread: 'th-1' }, { from: 1 }], filter => plansOf(store => store.requests(filter)))
      assert.deepStrictEqual(
        plans.map(([, counts]) => counts?.[0]),
        [
          'SEARCH usage_entries USING INDEX usage_entries_account (account=?)',
          'SEARCH usage_entries USING INDEX usage_entries_thread_at (thread=?)',
          'SEARCH usage_entries USING INDEX usage_entries_at (at>?)',
        ],
      )
      assert.notInclude(plans.map(([rows]) => rows?.join('\n')).join('\n'), 'TEMP B-TREE')
    }),
  )

  it.effect('answers the same rows and counts under each filter as the store in memory', () =>
    Effect.gen(function* () {
      const queries: ReadonlyArray<UsageRequestsQuery> = [
        {},
        { account: 'work' },
        { account: 'work', outcome: 'failed' },
        { thread: 'th-1', from: 2 },
        { to: 3 },
        { purpose: 'other' },
        { search: 'OPUS' },
        { search: '100%' },
        { from: 1, to: 4, purpose: 'agent', account: 'work', search: 'work', limit: 1, offset: 1 },
      ]
      const answers = Effect.gen(function* () {
        const store = yield* UsageStore
        yield* Effect.forEach(
          [
            usageCall({ at: 1 }),
            usageCall({ at: 2, outcome: 'failed' }),
            usageCall({ at: 3, account: null, purpose: null, thread: 'th-2' }),
            usageCall({ at: 4, model: 'haiku' }),
          ],
          entry => store.append(entry),
        )
        return yield* Effect.forEach(queries, query => store.requests(query))
      })
      assert.deepStrictEqual(
        yield* answers.pipe(Effect.provide(Layer.provideMerge(sqlUsageStore, sqlite))),
        yield* answers.pipe(Effect.provide(memoryUsageStore)),
      )
    }),
  )
})
