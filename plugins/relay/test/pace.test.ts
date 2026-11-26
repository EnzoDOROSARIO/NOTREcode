import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { makeRelayPacer } from '../src/pace.ts'

describe('relay pacer', () => {
  it.effect('lets the burst through at once, then waits for a token instead of dropping a record', () =>
    Effect.gen(function* () {
      const pacer = yield* makeRelayPacer({ recordsPerSecond: 100, burst: 2 })
      yield* pacer.acquire
      yield* pacer.acquire
      const done = yield* Deferred.make<void>()
      const waiting = yield* pacer.acquire.pipe(
        Effect.tap(() => Deferred.succeed(done, undefined)),
        Effect.forkChild,
      )
      assert.isFalse(yield* Deferred.isDone(done), 'the third record waits: the burst is spent')
      yield* TestClock.adjust('10 millis')
      yield* Deferred.await(done)
      yield* Fiber.join(waiting)
    }),
  )

  it.effect('hands tokens out in arrival order and finishes every record', () =>
    Effect.gen(function* () {
      const pacer = yield* makeRelayPacer({ recordsPerSecond: 100, burst: 1 })
      const order: Array<number> = []
      const done = yield* Deferred.make<void>()
      const record = (index: number) =>
        Effect.gen(function* () {
          yield* pacer.acquire
          order.push(index)
          if (index === 4) yield* Deferred.succeed(done, undefined)
        })
      yield* Effect.forEach([0, 1, 2, 3, 4], index => Effect.forkChild(record(index)), { discard: true })
      while (!(yield* Deferred.isDone(done))) yield* TestClock.adjust('10 millis')
      assert.deepStrictEqual(order, [0, 1, 2, 3, 4], 'the lock hands tokens out in arrival order')
    }),
  )
})
