import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { emptyLimitRow, makeLimitStore, maxPauseMillis, SearchLimits, serialHoldMillis, type LimitStore } from '../src/search-limits.ts'

const at = 1_000_000

const scratchDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'limits.db')
})

const withSqliteStore = <A, E>(filename: string, use: (store: LimitStore) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const store = yield* makeLimitStore(sql)
    return yield* use(store)
  }).pipe(Effect.provide(SqlitePlatform.node({ filename })))

describe('search limits decisions', () => {
  it('counts a fixed window from its first request and resets it after its seconds', () => {
    const limits = { window: { requests: 2, seconds: 60 } }
    const first = SearchLimits.decideReserve(emptyLimitRow, limits, at)
    assert.isTrue(first.allowed)
    if (!first.allowed) return
    assert.strictEqual(first.next.used, 1)
    assert.strictEqual(first.next.windowStart, at)

    const second = SearchLimits.decideReserve(first.next, limits, at + 5_000)
    assert.isTrue(second.allowed)
    if (!second.allowed) return
    assert.strictEqual(second.next.used, 2)

    const third = SearchLimits.decideReserve(second.next, limits, at + 10_000)
    assert.isFalse(third.allowed)
    if (third.allowed) return
    assert.strictEqual(third.until, at + 60_000)
    assert.strictEqual(third.reason, 'limit of 2 requests per 60 s')

    const afterReset = SearchLimits.decideReserve(second.next, limits, at + 60_000)
    assert.isTrue(afterReset.allowed)
    if (!afterReset.allowed) return
    assert.strictEqual(afterReset.next.used, 1)
    assert.strictEqual(afterReset.next.windowStart, at + 60_000)
  })

  it('holds a serial slot for 25 s and spaces after the call ends', () => {
    const limits = { serial: true, spacingMillis: 1_000 }
    const reserved = SearchLimits.decideReserve(emptyLimitRow, limits, at)
    assert.isTrue(reserved.allowed)
    if (!reserved.allowed) return
    assert.strictEqual(reserved.next.busyUntil, at + serialHoldMillis)
    const busy = SearchLimits.decideReserve(reserved.next, limits, at + 5_000)
    assert.isFalse(busy.allowed)
    if (busy.allowed) return
    assert.strictEqual(busy.until, at + serialHoldMillis)

    const finished = SearchLimits.decideFinish(reserved.next, limits, at + 2_000)
    assert.strictEqual(finished.busyUntil, at + 3_000)
    const spaced = SearchLimits.decideReserve(finished, limits, at + 2_500)
    assert.isFalse(spaced.allowed)
    if (spaced.allowed) return
    assert.strictEqual(spaced.until, at + 3_000)
    assert.isTrue(SearchLimits.decideReserve(finished, limits, at + 3_000).allowed)
  })

  it('spaces requests without serial, and keeps a pause until its reset', () => {
    const limits = { spacingMillis: 500 }
    const first = SearchLimits.decideReserve(emptyLimitRow, limits, at)
    assert.isTrue(first.allowed)
    if (!first.allowed) return
    assert.strictEqual(first.next.busyUntil, at + 500)
    assert.isFalse(SearchLimits.decideReserve(first.next, limits, at + 499).allowed)

    const paused = SearchLimits.decidePause(first.next, at + 10_000, 'HTTP 429', at)
    assert.strictEqual(paused.pausedUntil, at + 10_000)
    const refused = SearchLimits.decideReserve(paused, limits, at + 9_999)
    assert.isFalse(refused.allowed)
    if (refused.allowed) return
    assert.strictEqual(refused.until, at + 10_000)
    assert.strictEqual(refused.reason, 'HTTP 429')
  })

  it('caps a pause at 48 h and keeps the later one', () => {
    const far = SearchLimits.decidePause(emptyLimitRow, at + 100 * 24 * 60 * 60 * 1_000, 'too far', at)
    assert.strictEqual(far.pausedUntil, at + maxPauseMillis)
    const later = SearchLimits.decidePause(far, at + 10_000, 'earlier', at)
    assert.strictEqual(later.pausedUntil, far.pausedUntil, 'a new pause never shortens the existing one')
    const hour = 60 * 60 * 1_000
    const extended = SearchLimits.decidePause(far, at + 72 * hour, 'later', at + 24 * hour)
    assert.strictEqual(extended.pausedUntil, at + 72 * hour)
    assert.strictEqual(extended.reason, 'later')
  })
})

describe('search limit stores', () => {
  it.effect('memory store reserves, finishes and pauses with the same decisions', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at)
      const store = yield* makeLimitStore(undefined)
      const limits = { window: { requests: 2, seconds: 60 }, serial: true, spacingMillis: 200 }
      const first = yield* store.reserve('one', limits)
      assert.isTrue(first.allowed)
      assert.isFalse((yield* store.reserve('one', limits)).allowed)
      yield* store.finish('one', limits)
      yield* TestClock.setTime(at + 200)
      assert.isTrue((yield* store.reserve('one', limits)).allowed)
      const paused = yield* store.pause('one', at + 10_000, 'limited')
      assert.strictEqual(paused, at + 10_000)
      const rows = yield* store.read()
      assert.strictEqual(rows.get('one')?.pausedUntil, at + 10_000)
      assert.strictEqual(rows.get('one')?.reason, 'limited')
    }),
  )

  it.effect('SQLite store keeps a pause across two opens on one file and shares its count', () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(at)
        const filename = yield* scratchDatabase
        const limits = { window: { requests: 1, seconds: 60 } }
        const first = yield* withSqliteStore(filename, store =>
          Effect.gen(function* () {
            assert.isTrue((yield* store.reserve('shared', limits)).allowed)
            yield* store.pause('shared', at + 30_000, 'HTTP 429')
            const rows = yield* store.read()

            return rows.get('shared')
          }),
        )
        assert.strictEqual(first?.pausedUntil, at + 30_000)
        assert.strictEqual(first?.used, 1)

        yield* withSqliteStore(filename, store =>
          Effect.gen(function* () {
            const refused = yield* store.reserve('shared', limits)
            assert.isFalse(refused.allowed)
            if (refused.allowed) return
            assert.strictEqual(refused.until, at + 30_000)
            assert.strictEqual(refused.reason, 'HTTP 429')
          }),
        )
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('two SQLite stores on one file share one window count under concurrency', () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(at)
        const filename = yield* scratchDatabase
        const limits = { window: { requests: 2, seconds: 60 } }
        yield* Effect.all(
          [0, 1].map(() =>
            withSqliteStore(filename, store =>
              Effect.all(
                Array.from({ length: 2 }, () => store.reserve('joint', limits)),
                { concurrency: 2 },
              ),
            ),
          ),
          { concurrency: 2 },
        )
        const rows = yield* withSqliteStore(filename, store => store.read())
        assert.strictEqual(rows.get('joint')?.used, 2)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
