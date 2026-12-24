import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeTraceStore } from '../src/trace-store.ts'

describe('opening one trace', () => {
  // 2026-12-24: the spans have no index on their trace, so each statement walks the whole table (16.3 MB at 90,000 spans).
  it.effect('reads the span table once, and says of the trace what the list says', () =>
    Effect.gen(function* () {
      const store = yield* makeTraceStore({})
      const sql = yield* SqlClient.SqlClient
      const span = (id: string, trace: string, input: Record<string, string | number | null>) =>
        sql`INSERT INTO trace_spans ${sql.insert({ span_id: id, trace_id: trace, name: `op ${id}`, status: 'ok', attributes: '{}', ...input })}`
      // The root starts after a span whose parent was not stored, and only later spans name the thread and the run.
      yield* span('orphan', 'mixed', { parent_span_id: 'gone', start_us: 1_000, end_us: 9_000, operation_id: 'orphan.op', pid: 1 })
      yield* span('root', 'mixed', { start_us: 2_000, end_us: 5_000, operation_id: 'root.op', correlation_id: 'c-1', plan_identity: 'plan-1', pid: 7 })
      yield* span('child', 'mixed', { parent_span_id: 'root', start_us: 3_000, end_us: 4_000, status: 'error', thread: 'th-1', run_id: 'run-1' })
      yield* span('later', 'mixed', { parent_span_id: 'root', start_us: 4_000, end_us: 4_500, thread: 'th-2', run_id: 'run-0' })
      yield* span('headless', 'orphans', { parent_span_id: 'gone', start_us: 500, end_us: 600 })
      yield* span('second', 'orphans', { parent_span_id: 'gone', start_us: 700, end_us: 800, pid: 3 })

      const listed = yield* store.list({})
      assert.sameMembers(
        listed.map(trace => trace.traceId),
        ['mixed', 'orphans'],
      )
      for (const summary of listed) {
        const { tree, ...opened } = yield* store.get(summary.traceId)
        assert.deepStrictEqual(opened, summary)
        assert.lengthOf(tree, summary.spans)
      }

      const statements: Array<string> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            if (key === 'db.query.text' && typeof value === 'string') statements.push(value)
            attribute(key, value)
          }
          return span
        },
      })
      yield* store.get('mixed').pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.lengthOf(
        statements.filter(text => text.includes('FROM trace_spans')),
        1,
      )
    }).pipe(Effect.provide(Layer.fresh(SqliteClient.layer({ filename: ':memory:' }))), Effect.scoped),
  )
})
