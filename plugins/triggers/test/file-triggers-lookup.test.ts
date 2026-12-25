import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Trigger } from '../src/contracts.ts'
import { makeStore, migrations } from '../src/store.ts'

const trigger = (id: string, createdAt: number, file: string | null): Trigger => ({
  id,
  name: id,
  source: { type: 'timer', config: { every: '30m' } },
  where: [],
  action: { _tag: 'Wake', threadId: 'thread-1' },
  dedupKey: null,
  rateLimit: { max: 60, perSeconds: 60 },
  onMissed: 'latest',
  once: false,
  enabled: true,
  origin: file === null ? 'api' : 'file',
  file,
  createdBy: 'test',
  createdAt,
  updatedAt: createdAt,
  summary: 'timer · every 30 minutes',
  fires: 0,
  lastFiredAt: null,
})

describe('the triggers that came from a file', () => {
  // 2026-12-25: each server start read all 6,671 triggers to find 2 of them, 841 ms with the file not yet in memory.
  it.effect('are found by their origin, newest first, without reading or sorting the others', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'triggers', migrations })
      const store = yield* makeStore
      const sql = yield* SqlClient.SqlClient
      yield* store.put(trigger('older', 1_000, 'older.json'))
      yield* store.put(trigger('by-hand', 2_000, null))
      yield* store.put(trigger('newer', 3_000, 'newer.json'))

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
      const listed = yield* store.list({ origin: 'file' }).pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.deepStrictEqual(
        listed.map(stored => stored.trigger.id),
        ['newer', 'older'],
      )

      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0] ?? ''}`, ['file'])
      assert.deepStrictEqual(
        plan.map(step => step.detail),
        ['SEARCH triggers USING INDEX triggers_origin (origin=?)'],
      )
    }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: ':memory:' }))), Effect.scoped),
  )
})
