import { assert, describe, it } from '@effect/vitest'
import type { Participant } from '@notrecode/kernel/invocation'
import { Effect, Fiber, Option, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { type DeviceRow, type DeviceRows, keepsPage, type PageAccess, pageStore } from '../src/persisted-pages.ts'

/** The device in memory, counting each write so the batching shows. */
const memoryRows = Effect.gen(function* () {
  const rows = new Map<string, DeviceRow>()
  const writes = yield* Ref.make(0)
  const device: DeviceRows = {
    get: key => Effect.sync(() => Option.fromNullishOr(rows.get(key))),
    write: options =>
      Effect.andThen(
        Ref.update(writes, count => count + 1),
        Effect.sync(() => {
          for (const row of options.put) rows.set(row.key, row)
          for (const key of options.remove) rows.delete(key)
        }),
      ),
    sizes: Effect.sync(() => Array.from(rows.values(), row => ({ key: row.key, at: row.at, bytes: row.bytes }))),
    clear: Effect.sync(() => rows.clear()),
  }

  return { rows, writes, device }
})

const mine: PageAccess = { visibility: 'shared', createdBy: 'alice', enforced: true }
const alice: Participant = { id: 'alice', kind: 'human' }

describe('a thread page on the device', () => {
  it('is kept only for a thread the participant started and shares, or while no organization exists', () => {
    assert.isTrue(keepsPage({ participant: 'alice', access: mine }))
    assert.isTrue(keepsPage({ participant: 'alice', access: { visibility: 'private', createdBy: 'bob', enforced: false } }))
    assert.isFalse(keepsPage({ participant: 'alice', access: { ...mine, visibility: 'private' } }), 'private')
    assert.isFalse(keepsPage({ participant: 'alice', access: { ...mine, createdBy: 'bob' } }), 'shared with me')
  })

  it.effect('a kept thread is admitted for its participant, and the access is asked once a minute per thread', () =>
    Effect.gen(function* () {
      const { device } = yield* memoryRows
      const asked = yield* Ref.make(0)
      const pages = yield* pageStore({
        rows: device,
        access: thread =>
          Effect.as(
            Ref.update(asked, count => count + 1),
            thread === 'private' ? { ...mine, visibility: 'private' as const } : mine,
          ),
      })
      assert.strictEqual(yield* pages.admits({ participant: alice, thread: 't1' }), 'keeps')
      assert.strictEqual(yield* pages.admits({ participant: alice, thread: 't1' }), 'keeps')
      assert.strictEqual(yield* Ref.get(asked), 1)
      assert.strictEqual(yield* pages.admits({ participant: alice, thread: 'private' }), 'drops')
      const agentForAlice: Participant = { id: 'agent-1', kind: 'agent', onBehalfOf: alice }
      assert.strictEqual(yield* pages.admits({ participant: agentForAlice, thread: 't2' }), 'keeps', 'an agent acting for Alice keeps her thread')
      assert.strictEqual(yield* pages.admits({ participant: { id: 'bob', kind: 'human' }, thread: 't3' }), 'drops', "Bob doesn't keep Alice's thread")
      yield* TestClock.adjust('61 seconds')
      yield* pages.admits({ participant: alice, thread: 't1' })
      assert.strictEqual(yield* Ref.get(asked), 5, 'asked again after a minute')
    }).pipe(Effect.scoped),
  )

  it.effect(
    'writes land 500 ms after the first answer, then at most every 10 s or at once when the page hides, and a pending one is drawn before it lands',
    () =>
      Effect.gen(function* () {
        const { rows, writes, device } = yield* memoryRows
        const pages = yield* pageStore({ rows: device, access: () => Effect.succeed(mine) })
        yield* pages.put('a', 'page a')
        yield* pages.put('b', 'page b')
        assert.deepStrictEqual(yield* pages.get('a'), Option.some('page a'), 'drawn before it lands')
        assert.strictEqual(yield* Ref.get(writes), 0)
        yield* TestClock.adjust('500 millis')
        assert.strictEqual(yield* Ref.get(writes), 1, 'both in one write')
        assert.strictEqual(rows.size, 2)

        yield* pages.put('c', 'page c')
        yield* TestClock.adjust('9 seconds')
        assert.isFalse(rows.has('c'))
        yield* TestClock.adjust('1 second')
        assert.isTrue(rows.has('c'), 'ten seconds after the last write')

        yield* pages.put('d', 'page d')
        yield* pages.writeNow
        assert.isTrue(rows.has('d'), 'a page hiding writes what is pending at once')
        assert.strictEqual(yield* Ref.get(writes), 3)
        yield* TestClock.adjust('10 seconds')
        assert.strictEqual(yield* Ref.get(writes), 3, 'the scheduled write finds nothing left')
      }).pipe(Effect.scoped),
  )

  it.effect('past 256 rows the oldest go, a row older than 30 days is not drawn, and `clear` empties the device', () =>
    Effect.gen(function* () {
      const { rows, device } = yield* memoryRows
      const pages = yield* pageStore({ rows: device, access: () => Effect.succeed(mine) })
      for (const index of Array.from({ length: 300 }, (_, at) => at)) {
        yield* pages.put(`row ${index}`, index)
        yield* TestClock.adjust('10 seconds')
      }
      assert.strictEqual(rows.size, 256)
      assert.isFalse(rows.has('row 0'))
      assert.isTrue(rows.has('row 299'))

      yield* TestClock.adjust('31 days')
      assert.deepStrictEqual(yield* pages.get('row 299'), Option.none())
      yield* pages.clear
      assert.strictEqual(rows.size, 0)
    }).pipe(Effect.scoped),
  )

  it.effect('a device that never answers holds a page back for a second, then the page is read from the server', () =>
    Effect.gen(function* () {
      const { device } = yield* memoryRows
      const pages = yield* pageStore({ rows: { ...device, get: () => Effect.never }, access: () => Effect.succeed(mine) })
      const read = yield* Effect.forkChild(pages.get('a'))
      yield* TestClock.adjust('999 millis')
      assert.isUndefined(read.pollUnsafe(), 'a slow device still has its chance')
      yield* TestClock.adjust('1 millis')
      assert.deepStrictEqual(yield* Fiber.join(read), Option.none())
    }).pipe(Effect.scoped),
  )

  it.effect('an access question the server leaves open counts as no answer after two seconds, and is asked again the next time', () =>
    Effect.gen(function* () {
      const { device } = yield* memoryRows
      const silent = yield* Ref.make(true)
      const pages = yield* pageStore({ rows: device, access: () => Effect.flatMap(Ref.get(silent), quiet => (quiet ? Effect.never : Effect.succeed(mine))) })
      const asked = yield* Effect.forkChild(pages.admits({ participant: alice, thread: 't1' }))
      yield* TestClock.adjust('1999 millis')
      assert.isUndefined(asked.pollUnsafe(), 'a slow server still has its chance')
      yield* TestClock.adjust('1 millis')
      assert.strictEqual(yield* Fiber.join(asked), 'unanswered')
      yield* Ref.set(silent, false)
      assert.strictEqual(yield* pages.admits({ participant: alice, thread: 't1' }), 'keeps', 'not remembered as a verdict')
    }).pipe(Effect.scoped),
  )

  it.effect('a page larger than 4 MiB never reaches the device', () =>
    Effect.gen(function* () {
      const { rows, device } = yield* memoryRows
      const pages = yield* pageStore({ rows: device, access: () => Effect.succeed(mine) })
      yield* pages.put('huge', 'x'.repeat(5 * 1024 * 1024))
      yield* TestClock.adjust('1 second')
      assert.strictEqual(rows.size, 0)
    }).pipe(Effect.scoped),
  )
})
