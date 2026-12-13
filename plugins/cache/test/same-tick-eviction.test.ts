import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { cacheGet, cachePut, cacheStats } from '../src/contracts.ts'
import { cachePlugin } from '../src/index.ts'
import { database } from './harness.ts'

/**
 * Two writes in one clock tick are still two writes: the second one is the newer. `stored_at` alone cannot say that, so
 * these tests pin the tie-break — a row inserted later must win the bound, the stats and an upsert at capacity.
 */

const put = (kernel: KernelShape, key: string) => kernel.invoke(cachePut, { key, body: `body of ${key}` })

describe('shared cache order within one clock tick', () => {
  it.effect('keeps the second of two writes in one clock tick at maxEntries 1', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([cachePlugin({ maxEntries: 1 })])
      yield* put(kernel, 'first')
      yield* put(kernel, 'second')
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'first' }), 'the earlier write is the one past the bound')
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'second' }), 'the later write in the same tick survives')
      const stats = yield* kernel.invoke(cacheStats, {})
      assert.strictEqual(stats.newest, 'second', 'the stats name the row that survived as the newest')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a same-tick replacement at capacity counts as the newest write', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([cachePlugin({ maxEntries: 2 })])
      yield* put(kernel, 'a')
      yield* put(kernel, 'b')
      yield* put(kernel, 'a')
      yield* put(kernel, 'c')
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'a' }), 'the replaced row was written last among equals')
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'b' }), 'the untouched earliest row is the one evicted')
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'c' }), 'the newest write is never the evicted one')
      const stats = yield* kernel.invoke(cacheStats, {})
      assert.strictEqual(stats.oldest, 'a')
      assert.strictEqual(stats.newest, 'c')
    }).pipe(Effect.provide(database)),
  )

  it.effect('different timestamps still evict by time', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([cachePlugin({ maxEntries: 1 })])
      yield* TestClock.setTime(1_000)
      yield* put(kernel, 'first')
      yield* TestClock.setTime(2_000)
      yield* put(kernel, 'second')
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'first' }))
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'second' }))
      const stats = yield* kernel.invoke(cacheStats, {})
      assert.strictEqual(stats.oldest, 'second')
      assert.strictEqual(stats.newest, 'second')
    }).pipe(Effect.provide(database)),
  )
})
