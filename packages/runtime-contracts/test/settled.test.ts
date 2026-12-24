import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { settled } from '../src/settled.ts'

const wait = { quiet: '250 millis', atMost: '2 seconds' } as const

/** Follows a queue of changes; `signals` holds each signal with its time since the reader was ready. */
const follow = Effect.gen(function* () {
  const changes = yield* Queue.unbounded<number>()
  const seen: Array<readonly [at: number, change: number]> = []
  yield* Stream.fromQueue(changes).pipe(
    settled(wait),
    Stream.runForEach(change => Effect.map(Clock.currentTimeMillis, at => seen.push([at, change]))),
    Effect.forkScoped,
  )
  // One burst first, left out below: the forked reader starts during the first step, the second one ends its burst.
  yield* Queue.offer(changes, -1)
  yield* TestClock.adjust('1 second')
  yield* TestClock.adjust('10 seconds')
  const ready = yield* Clock.currentTimeMillis

  return { changes, signals: () => seen.slice(1).map(([at, change]) => [at - ready, change]) }
})

describe('settled', () => {
  it.effect('signals every two seconds while a change comes every 100 ms, and never again once they stop', () =>
    Effect.gen(function* () {
      const { changes, signals } = yield* follow
      for (let change = 0; change < 100; change++) {
        yield* Queue.offer(changes, change)
        yield* TestClock.adjust('100 millis')
      }
      yield* TestClock.adjust('1 minute')
      assert.deepStrictEqual(signals(), [
        [2000, 19],
        [4000, 39],
        [6000, 59],
        [8000, 79],
        [10_000, 99],
      ])
    }),
  )

  it.effect('signals a short burst once, as soon as it is quiet, and counts the limit afresh for the next', () =>
    Effect.gen(function* () {
      const { changes, signals } = yield* follow
      yield* Queue.offer(changes, 1)
      yield* TestClock.adjust('100 millis')
      yield* Queue.offer(changes, 2)
      yield* TestClock.adjust('1900 millis')
      yield* Queue.offer(changes, 3)
      yield* TestClock.adjust('10 seconds')
      assert.deepStrictEqual(signals(), [
        [350, 2],
        [2250, 3],
      ])
    }),
  )

  it.effect('a stream that ends or fails signals its last changes first', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* Stream.make(1, 2, 3).pipe(settled(wait), Stream.runCollect), [3])
      const seen: Array<number> = []
      const failure = yield* Stream.make(1, 2).pipe(
        Stream.concat(Stream.fail('gone')),
        settled(wait),
        Stream.runForEach(change => Effect.sync(() => seen.push(change))),
        Effect.flip,
      )
      assert.deepStrictEqual([seen, failure], [[2], 'gone'])
    }),
  )
})
