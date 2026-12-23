import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { migrate } from '@notrecode/storage'
import { statementPlans } from '@notrecode/storage/testing'
import { Deferred, Effect, Tracer } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import { threadsPlugin } from '../src/index.ts'
import { ThreadSearchIndex } from '../src/search.ts'
import { migrations } from '../src/store.ts'
import { database } from './harness.ts'

/** More than one repair step reads. */
const entries = 1_200

const fill = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* migrate({ plugin: 'threads', migrations })
    yield* sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49)
      INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
      SELECT 't-' || i, 'Thread ' || i, NULL, ${JSON.stringify({ id: 'mirror', kind: 'human', installation: null })}, 1000, 1000, NULL FROM n`
    yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${entries})
      INSERT INTO thread_search_entries (id, thread_id, kind, text) SELECT 'm-' || i, 't-' || (i % 50), 'message', 'entry number ' || i FROM n`
    assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
  })

/** An entry the index lost and a row whose entry is gone, one of each past the first repair step. */
const damage = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql`DELETE FROM threads_search_fts WHERE entry_id IN ('m-42', 'm-1100')`
    yield* sql`INSERT INTO threads_search_fts (entry_id, thread_id, kind, text) VALUES ('gone', 't-1', 'message', 'orphan')`
  })

const indexed = (sql: SqlClient.SqlClient) =>
  Effect.map(sql<{ entry_id: string }>`SELECT entry_id FROM threads_search_fts`, rows => rows.map(row => row.entry_id).sort())

const messages = Array.from({ length: entries }, (_, index) => `m-${index + 1}`)
const titles = Array.from({ length: 50 }, (_, index) => `title:t-${index}`)

/** Records the statements about the full-text index, and says when a repair ended. */
const watching = Effect.gen(function* () {
  const repaired = yield* Deferred.make<void>()
  const statements: Array<string> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      const attribute = span.attribute.bind(span)
      span.attribute = (key, value) => {
        if (key === 'db.query.text' && typeof value === 'string' && /(FROM|INTO) threads_search_fts/u.test(value)) statements.push(value)
        attribute(key, value)
      }
      const end = span.end.bind(span)
      span.end = (time, exit) => {
        end(time, exit)
        if (options.name === 'threads search-index repair') Deferred.doneUnsafe(repaired, Effect.void)
      }
      return span
    },
  })

  return { repaired: Deferred.await(repaired), statements, tracer }
})

/**
 * Every kernel start read the whole full-text index twice to look for entries it misses, one-shot commands included: the
 * index only finds words, so an entry id is found by reading every row (2026-12-23).
 */
describe('thread search index at start', () => {
  it.effect('a start over an index that exists reads none of its rows', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* fill(sql)
      assert.deepStrictEqual(yield* indexed(sql), messages.toSorted(), 'the first start fills it')

      const plans = yield* statementPlans(sql, ThreadSearchIndex.prepare(sql), statement => /threads_search_fts|thread_search_entries/u.test(statement))
      assert.isNotEmpty(plans)
      // `VIRTUAL TABLE INDEX 0:` ends there when the table is read whole; a row id follows it otherwise.
      assert.deepStrictEqual(
        plans.flatMap(plan => plan.steps.filter(step => /VIRTUAL TABLE INDEX \d+:$|SCAN (entry|thread_search_entries)/u.test(step))),
        [],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a server repairs the index a while after it answers', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* fill(sql)
      yield* damage(sql)
      const seen = yield* watching
      yield* makeKernelWithBus([threadsPlugin]).pipe(Effect.provideService(Tracer.Tracer, seen.tracer))
      assert.lengthOf(seen.statements, 1, 'before it answers: only whether the index opens')

      yield* TestClock.adjust('1 minute')
      yield* seen.repaired
      assert.deepStrictEqual(
        yield* indexed(sql),
        [...messages, ...titles].sort(),
        'the missing entries and the titles without one are there, the orphan is gone',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect.each([{ submitOnly: true }, { recoverRuns: false }])('a one-shot command or a process beside the live server never checks it: %j', lifetime =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* fill(sql)
      const seen = yield* watching
      yield* makeKernelWithBus([threadsPlugin]).pipe(Effect.provideService(Tracer.Tracer, seen.tracer), Effect.provideService(HostLifetime, lifetime))
      yield* TestClock.adjust('1 hour')
      assert.lengthOf(seen.statements, 1)
    }).pipe(Effect.provide(database)),
  )
})
