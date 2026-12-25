import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber } from 'effect'
import { PageTurns } from '../src/page-turns.ts'

/** Reads that end when the test says so: `started` is the order they got a place in. */
const reads = (places: number) => {
  const turns = PageTurns.make({ places })
  const started: Array<string> = []
  const running: Array<Deferred.Deferred<void>> = []

  return {
    started,
    /** Asks for a read of `thread`; it runs or stands in line when this returns. */
    ask: (thread: string) =>
      Effect.gen(function* () {
        const end = yield* Deferred.make<void>()
        const read = Effect.suspend(() => {
          started.push(thread)
          running.push(end)
          return Deferred.await(end)
        })

        return yield* Effect.forkChild(turns.read(thread)(read), { startImmediately: true })
      }),
    /** Ends the read that runs longest and waits until the next in line had its chance to start. */
    endOne: Effect.gen(function* () {
      const end = running.shift()
      if (end === undefined) return
      yield* Deferred.succeed(end, undefined)
      yield* Effect.yieldNow
    }),
  }
}

describe('page turns', () => {
  it.effect('an open page gets each of its reads while a walk goes on over ever new threads', () =>
    Effect.gen(function* () {
      const { ask, endOne, started } = reads(1)
      yield* ask('walk 0')
      yield* ask('page')
      yield* ask('page')
      yield* ask('page')
      for (let n = 1; n <= 20; n++) {
        yield* ask(`walk ${n}`)
        yield* endOne
      }
      const places = started.flatMap((thread, at) => (thread === 'page' ? [at] : []))
      assert.lengthOf(places, 3, started.join(', '))
      assert.isAtMost(places[2] ?? Infinity, 8, started.join(', '))
    }),
  )

  it.effect('a burst on one thread does not hold the first read of another behind all of it', () =>
    Effect.gen(function* () {
      const { ask, endOne, started } = reads(1)
      for (let n = 0; n < 10; n++) yield* ask('burst')
      yield* ask('page')
      yield* endOne
      yield* endOne
      assert.deepStrictEqual(started, ['burst', 'burst', 'page'])
    }),
  )

  it.effect('never runs more reads than it has places, and a read stopped in line or while it runs gives its place on', () =>
    Effect.gen(function* () {
      const { ask, endOne, started } = reads(2)
      const first = yield* ask('a')
      yield* ask('b')
      const waiting = yield* ask('c')
      yield* ask('d')
      assert.deepStrictEqual(started, ['a', 'b'])
      yield* Fiber.interrupt(waiting)
      yield* Fiber.interrupt(first)
      yield* Effect.yieldNow
      assert.deepStrictEqual(started, ['a', 'b', 'd'])
      yield* endOne
      yield* endOne
      yield* endOne
      yield* ask('e')
      yield* ask('f')
      yield* ask('g')
      assert.deepStrictEqual(started, ['a', 'b', 'd', 'e', 'f'])
    }),
  )
})
