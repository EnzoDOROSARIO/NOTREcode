import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Option, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeStore, migrations } from '../src/store.ts'

describe('the attempt a fire retries', () => {
  // 2026-12-24: every fire of the trigger was read for it, 49 ms on average and 1.2 s at worst on a busy server.
  it.effect('is found by its trigger and dedup key, without reading the fires that went through', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'triggers', migrations })
      const store = yield* makeStore
      const sql = yield* SqlClient.SqlClient
      const fire = (id: string, outcome: string, key: string) =>
        sql`INSERT INTO trigger_fires (id, trigger_id, trigger_name, at, outcome, reason, dedup_key, event, result, depth)
          VALUES (${id}, 't1', 'digest', 1000, ${outcome}, 'test', ${key}, 'null', NULL, 0)`
      yield* fire('went', 'fired', 'a')
      yield* fire('broke', 'failed', 'b')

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
      assert.deepStrictEqual(yield* store.resumeFiring({ triggerId: 't1', dedupKey: 'a' }), Option.none())
      const resumed = yield* store.resumeFiring({ triggerId: 't1', dedupKey: 'b' }).pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.deepStrictEqual(resumed, Option.some({ fireId: 'broke', attempt: 1 }))

      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0] ?? ''}`, ['t1', 'b'])
      assert.include(
        plan.map(step => step.detail),
        'SEARCH f USING INDEX trigger_fires_retry (trigger_id=? AND dedup_key=?)',
      )
    }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: ':memory:' }))), Effect.scoped),
  )
})
