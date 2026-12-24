import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeStore, migrations } from '../src/store.ts'

describe('the time the next row is archived', () => {
  // 2026-12-24: every change of an inbox read its 9,990 waiting rows whole for it, 24 ms on average on a busy server.
  it.effect('is answered from an index, and skips the rows that wait for a person', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'inbox', migrations })
      const sql = yield* SqlClient.SqlClient
      const store = makeStore({ sql })
      const row = (id: string, input: { readonly kind?: string; readonly status: string; readonly at: number; readonly needsYou?: number }) =>
        sql`INSERT INTO inbox_items ${sql.insert({
          id,
          participant: '{}',
          participant_id: 'alice',
          kind: input.kind ?? 'finished',
          needs_you: input.needsYou ?? 0,
          title: id,
          body: '',
          status: input.status,
          dedupe_key: id,
          created_at: input.at,
          updated_at: input.at,
        })}`
      yield* row('asks', { kind: 'needsApproval', status: 'unread', at: 1, needsYou: 1 })
      yield* row('read', { status: 'read', at: 500 })
      yield* row('unread', { status: 'unread', at: 100 })
      yield* row('failed', { kind: 'failed', status: 'read', at: 50 })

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
      const ages = { readMs: 10, unreadMs: 1_000, failedReadMs: 2_000 }
      assert.strictEqual(yield* store.nextArchiveAt(ages).pipe(Effect.provideService(Tracer.Tracer, recording)), 510)
      assert.strictEqual(yield* store.nextArchiveAt({ ...ages, readMs: 0 }), 1_100)
      assert.strictEqual(yield* store.nextArchiveAt({ ...ages, readMs: 0, unreadMs: 0 }), 2_050)

      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0] ?? ''}`, [1, 1, 1, 1, 1, 1])
      assert.match(plan.map(step => step.detail).join('; '), /inbox_items USING COVERING INDEX inbox_items_waiting/u)
    }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: ':memory:' }))), Effect.scoped),
  )
})
