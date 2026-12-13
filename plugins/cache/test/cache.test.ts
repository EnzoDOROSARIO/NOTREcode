import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { cacheDelete, cacheGet, cachePut, cacheStats, maxEntryCharacters } from '../src/contracts.ts'
import { cachePlugin } from '../src/index.ts'
import { database } from './harness.ts'

/** The entry the prototype's `tooling/cache/store.ts` stores, so the coordinator carries exactly what a writer signs. */
const entry = (key: string) =>
  JSON.stringify({ version: 1, key, task: 'typecheck', ok: true, millis: 1234, at: '2026-11-29T00:00:00.000Z', log: 'passed', signer: 'm1' })

const put = (kernel: KernelShape, key: string, body = entry(key)) => kernel.invoke(cachePut, { key, body })

describe('shared cache on the coordinator', () => {
  it.effect('stores and reads one entry per key, and answers null for a miss', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const kernel = yield* makeKernel([cachePlugin()])
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'missing' }), 'a miss is a value, not an error')
      const stored = yield* put(kernel, 'a'.repeat(64))
      assert.strictEqual(stored.key, 'a'.repeat(64))
      assert.strictEqual(stored.body, entry('a'.repeat(64)))
      assert.strictEqual(stored.storedAt, 5_000)
      const read = yield* kernel.invoke(cacheGet, { key: 'a'.repeat(64) })
      assert.deepStrictEqual(read, stored, 'the body is served byte for byte: a signature covers it')
      yield* TestClock.setTime(6_000)
      const overwritten = yield* put(kernel, 'a'.repeat(64), entry('a'.repeat(64)).replace('passed', 'passed again'))
      assert.strictEqual(overwritten.storedAt, 6_000, 'a second write replaces the row and moves its timestamp')
      const stats = yield* kernel.invoke(cacheStats, {})
      assert.deepStrictEqual(stats, { entries: 1, characters: overwritten.body.length, oldest: 'a'.repeat(64), newest: 'a'.repeat(64), maxEntries: 20_000 })
    }).pipe(Effect.provide(database)),
  )

  it.effect('evicts the oldest entry past the configured bound, never the newest', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([cachePlugin({ maxEntries: 2 })])
      yield* TestClock.setTime(1_000)
      yield* put(kernel, 'first')
      yield* TestClock.setTime(2_000)
      yield* put(kernel, 'second')
      yield* TestClock.setTime(3_000)
      yield* put(kernel, 'third')
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'first' }), 'past the bound the oldest row is gone')
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'second' }))
      assert.isNotNull(yield* kernel.invoke(cacheGet, { key: 'third' }))
      const stats = yield* kernel.invoke(cacheStats, {})
      assert.strictEqual(stats.entries, 2)
      assert.strictEqual(stats.maxEntries, 2)
    }).pipe(Effect.provide(database)),
  )

  it.effect('refuses a key that is a path and a body past the bound, and forgets a key only when confirmed', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([cachePlugin()])
      for (const key of ['../etc/passwd', 'a/b', '.', '', 'a'.repeat(201)]) {
        const refused = yield* Effect.result(put(kernel, key))
        assert.strictEqual(refused._tag, 'Failure', `${key} is not a cache key`)
      }
      const tooLong = yield* Effect.result(put(kernel, 'big', 'x'.repeat(maxEntryCharacters + 1)))
      assert.strictEqual(tooLong._tag, 'Failure')
      assert.deepStrictEqual(yield* kernel.invoke(cacheStats, {}), { entries: 0, characters: 0, oldest: null, newest: null, maxEntries: 20_000 })
      yield* put(kernel, 'gone')
      assert.deepStrictEqual(yield* kernel.invoke(cacheDelete, { key: 'gone', confirm: true }), { removed: true })
      assert.deepStrictEqual(yield* kernel.invoke(cacheDelete, { key: 'gone', confirm: true }), { removed: false }, 'a second delete changes nothing')
      assert.isNull(yield* kernel.invoke(cacheGet, { key: 'gone' }))
    }).pipe(Effect.provide(database)),
  )
})
