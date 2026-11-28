import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import { memoryUsageStore, sqlUsageStore, UsageStore, usagePlugin, type UsageRecordInput, usageRecord, usageReport } from '../src/index.ts'
import { agent } from '@maocode/kernel-test/invocation'

const call = (overrides: Partial<UsageRecordInput>): UsageRecordInput => ({
  provider: 'scripted',
  model: 'small',
  inputTokens: 10,
  outputTokens: 4,
  cachedTokens: 2,
  cacheWriteTokens: 0,
  costMicros: 0,
  measured: true,
  ...overrides,
})

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<UsageStore, unknown>]> = [
  ['memory', () => memoryUsageStore],
  ['sql', () => sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' })))],
]

describe.each(stores)('usage on the %s store', (_, store) => {
  it.effect('record defaults participant and thread from the caller and stamps the clock time', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* TestClock.adjust('5 seconds')
      const entry = yield* kernel
        .invoke(usageRecord, call({ costMicros: 7 }))
        .pipe(withInvocation(agent('agent:a', { scope: { thread: 'th-1' }, correlationId: 'c' })))
      assert.deepStrictEqual({ participant: entry.participant, thread: entry.thread, at: entry.at }, { participant: 'agent:a', thread: 'th-1', at: 5_000 })
      const explicit = yield* kernel.invoke(usageRecord, call({ costMicros: 1, participant: 'human:me' }))
      assert.deepStrictEqual({ participant: explicit.participant, hasThread: 'thread' in explicit }, { participant: 'human:me', hasThread: false })
    }).pipe(Effect.provide(store())),
  )

  it.effect('report groups by participant, thread or model, filters, and counts estimated calls', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call({ participant: 'a', thread: 't1', model: 'small', costMicros: 10 }))
      yield* kernel.invoke(usageRecord, call({ participant: 'a', thread: 't2', model: 'large', costMicros: 100, measured: false }))
      yield* kernel.invoke(usageRecord, call({ participant: 'b', model: 'small', costMicros: 1 }))

      const byParticipant = yield* kernel.invoke(usageReport, { groupBy: 'participant' })
      assert.deepStrictEqual(byParticipant.groups, [
        { key: 'a', calls: 2, inputTokens: 20, outputTokens: 8, cachedTokens: 4, cacheWriteTokens: 0, costMicros: 110, estimatedCalls: 1 },
        { key: 'b', calls: 1, inputTokens: 10, outputTokens: 4, cachedTokens: 2, cacheWriteTokens: 0, costMicros: 1, estimatedCalls: 0 },
      ])
      const byThread = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
      assert.deepStrictEqual(
        byThread.groups.map(group => [group.key, group.costMicros]),
        [
          [null, 1],
          ['t1', 10],
          ['t2', 100],
        ],
      )
      const smallOfA = yield* kernel.invoke(usageReport, { groupBy: 'model', participant: 'a', model: 'small' })
      assert.deepStrictEqual(
        smallOfA.groups.map(group => [group.key, group.calls]),
        [['small', 1]],
      )
    }).pipe(Effect.provide(store())),
  )

  it.effect('report covers a time range: from inclusive, to exclusive', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call({ costMicros: 1 }))
      yield* TestClock.adjust('1 second')
      yield* kernel.invoke(usageRecord, call({ costMicros: 10 }))
      yield* TestClock.adjust('1 second')
      yield* kernel.invoke(usageRecord, call({ costMicros: 100 }))
      const costIn = (range: { readonly from?: number; readonly to?: number }) =>
        kernel.invoke(usageReport, { groupBy: 'model', ...range }).pipe(Effect.map(report => report.groups.map(group => group.costMicros)))
      assert.deepStrictEqual(yield* costIn({ from: 1_000, to: 2_000 }), [10])
      assert.deepStrictEqual(yield* costIn({ from: 1_000 }), [110])
      assert.deepStrictEqual(yield* costIn({ to: 1_000 }), [1])
      assert.deepStrictEqual(yield* costIn({ from: 5_000 }), [])
    }).pipe(Effect.provide(store())),
  )

  it.effect('rejects negative or fractional counts at the boundary', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      const error = yield* Effect.flip(kernel.invokeEncoded('usage.record', call({ costMicros: -1 })))
      assert.strictEqual(error._tag, 'InvalidInput')
      const fractional = yield* Effect.flip(kernel.invokeEncoded('usage.record', { ...call({ costMicros: 1 }), inputTokens: 1.5 }))
      assert.strictEqual(fractional._tag, 'InvalidInput')
    }).pipe(Effect.provide(store())),
  )
})

describe('sqlUsageStore', () => {
  it.effect('keeps usage across store rebuilds on the same database and migrates once', () =>
    Effect.gen(function* () {
      const first = yield* makeKernel([usagePlugin]).pipe(Effect.provide(sqlUsageStore))
      yield* first.invoke(usageRecord, call({ costMicros: 3 }))
      const second = yield* makeKernel([usagePlugin]).pipe(Effect.provide(sqlUsageStore))
      const report = yield* second.invoke(usageReport, { groupBy: 'model' })
      assert.deepStrictEqual(
        report.groups.map(group => group.costMicros),
        [3],
      )
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )
})
