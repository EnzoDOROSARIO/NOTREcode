import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { FollowPace, FollowWakes } from '../src/follow-pace.ts'

/** How many times something paced by `every` happens over `ms` without any output or key. */
const timesIn = (ms: number, every: (quietMs: number) => number) => {
  let times = 0
  for (let at = 0; at < ms; at += every(at)) times++
  return times
}

describe('follow pace', () => {
  it('reads a terminal in use every 16 ms, and one left alone for a minute hundreds of times instead of thousands', () => {
    const pace = new FollowPace({ activePollMs: 16, idlePollMs: 250 })
    assert.strictEqual(pace.pollMs(0), 16)
    assert.strictEqual(pace.pollMs(60_000), 250)
    // 188 reads in the first three seconds, then four a second; every 16 ms would be 3 750.
    assert.strictEqual(timesIn(60_000, pace.pollMs), 416)
    // Three checks, then one every five seconds; one a second would be 60.
    assert.strictEqual(timesIn(60_000, pace.checkMs), 15)
  })

  it('never reads a quiet terminal more often than one in use', () => {
    assert.strictEqual(new FollowPace({ activePollMs: 1_000, idlePollMs: 250 }).pollMs(60_000), 1_000)
  })

  it.effect('a key typed into a quiet terminal ends the wait of every follow of it, and of no other terminal', () =>
    Effect.gen(function* () {
      const wakes = new FollowWakes()
      const one = yield* wakes.register('a')
      const two = yield* wakes.register('a')
      const other = yield* wakes.register('b')
      const waits = yield* Effect.forEach([one, two, other], follow => Effect.forkChild(follow.within(250)))
      yield* wakes.wake('a')
      // The clock has not moved: only the wake can have ended these two.
      assert.deepStrictEqual(yield* Effect.forEach(waits.slice(0, 2), Fiber.join), [true, true])
      yield* TestClock.adjust(250)
      assert.deepStrictEqual(yield* Effect.forEach(waits.slice(2), Fiber.join), [false], 'an untouched terminal waits its time out')
    }).pipe(Effect.scoped),
  )

  it.effect('a key typed while the follow was reading still ends its next wait', () =>
    Effect.gen(function* () {
      const wakes = new FollowWakes()
      const follow = yield* wakes.register('a')
      yield* wakes.wake('a')
      assert.isTrue(yield* follow.within(250))
    }).pipe(Effect.scoped),
  )
})
