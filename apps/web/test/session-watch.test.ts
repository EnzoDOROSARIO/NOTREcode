import { assert, describe, it } from '@effect/vitest'
import { Clock, Deferred, Effect, Fiber, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { firstCheckMillis, maxCheckMillis, nextCheckMillis, type SessionProblem, type SessionWatchTab, watchSession } from '../src/web/login/session-watch.ts'

/** A page whose tab is visible and never leaves: the watch's own cadence is what the test counts. */
const visible: SessionWatchTab = { isHidden: () => false, whenVisible: Effect.never }

/**
 * A check that answers the given problems in order (the last one repeats) and records when it ran, on the test clock:
 * nothing sleeps here, so the recorded instants are exactly the watch's own cadence.
 */
const recorder = (answers: ReadonlyArray<SessionProblem>) =>
  Effect.gen(function* () {
    const times = yield* Ref.make<ReadonlyArray<number>>([])
    const answer = yield* Ref.make(0)

    const check = Effect.gen(function* () {
      const index = yield* Ref.getAndUpdate(answer, current => current + 1)
      const now = yield* Clock.currentTimeMillis
      yield* Ref.update(times, seen => [...seen, now])

      return answers[Math.min(index, answers.length - 1)] ?? 'served'
    })
    return { times, check }
  })

describe('the served page session watch', () => {
  it.effect('a served page checks every 5 s', () =>
    Effect.gen(function* () {
      const page = yield* recorder(['served'])
      const fiber = yield* watchSession({ tab: visible, check: page.check, onExpired: Effect.void }).pipe(Effect.forkChild)
      yield* TestClock.adjust('26 seconds')
      assert.deepStrictEqual(yield* Ref.get(page.times), [5_000, 10_000, 15_000, 20_000, 25_000], 'one check per 5 s')
      yield* Fiber.interrupt(fiber)
    }),
  )

  it.effect('a check that keeps failing backs off to one a minute, and a served answer resets it', () =>
    Effect.gen(function* () {
      const failures = yield* recorder(['unreachable'])
      const failing = yield* watchSession({ tab: visible, check: failures.check, onExpired: Effect.void }).pipe(Effect.forkChild)
      yield* TestClock.adjust('200 seconds')
      assert.deepStrictEqual(yield* Ref.get(failures.times), [5_000, 15_000, 35_000, 75_000, 135_000, 195_000], 'the wait doubles from 5 s up to the 60 s cap')
      yield* Fiber.interrupt(failing)
      const recovered = yield* recorder(['unreachable', 'unreachable', 'served', 'unreachable'])
      const second = yield* watchSession({ tab: visible, check: recovered.check, onExpired: Effect.void }).pipe(Effect.forkChild)
      yield* TestClock.adjust('41 seconds')
      const secondTimes = (yield* Ref.get(recovered.times)).map(time => time - 200_000)
      assert.deepStrictEqual(secondTimes, [5_000, 15_000, 35_000, 40_000], 'a served answer restores the 5 s cadence')
      yield* Fiber.interrupt(second)
    }),
  )

  it.effect('a hidden tab asks nothing, and asks once more as soon as it is visible', () =>
    Effect.gen(function* () {
      let hidden = true
      const gate = yield* Deferred.make<void>()
      const tab: SessionWatchTab = { isHidden: () => hidden, whenVisible: Deferred.await(gate) }
      const page = yield* recorder(['served'])
      const fiber = yield* watchSession({ tab, check: page.check, onExpired: Effect.void }).pipe(Effect.forkChild)
      yield* TestClock.adjust('30 seconds')
      assert.deepStrictEqual(yield* Ref.get(page.times), [], 'no check while the tab is hidden')
      hidden = false
      yield* Deferred.succeed(gate, undefined)
      yield* TestClock.adjust('1 millis')
      assert.strictEqual((yield* Ref.get(page.times)).length, 1, 'one check the moment the tab is back')
      yield* Fiber.interrupt(fiber)
    }),
  )

  it.effect('an expired session ends the page once, and nothing checks after it', () =>
    Effect.gen(function* () {
      const page = yield* recorder(['expired'])
      const endings = yield* Ref.make(0)
      const fiber = yield* watchSession({ tab: visible, check: page.check, onExpired: Ref.update(endings, count => count + 1) }).pipe(Effect.forkChild)
      yield* TestClock.adjust('60 seconds')
      yield* Fiber.join(fiber)
      assert.strictEqual(yield* Ref.get(endings), 1, 'the page ended exactly once')
      assert.strictEqual((yield* Ref.get(page.times)).length, 1, 'the watch stopped with it')
    }),
  )

  it.effect('the next wait doubles from the first cadence and stops at the cap', () => {
    assert.strictEqual(nextCheckMillis(0, 'unreachable'), firstCheckMillis)
    assert.strictEqual(nextCheckMillis(firstCheckMillis, 'unreachable'), 10_000)
    assert.strictEqual(nextCheckMillis(40_000, 'broken'), maxCheckMillis)
    assert.strictEqual(nextCheckMillis(maxCheckMillis, 'unreachable'), maxCheckMillis)
    assert.strictEqual(nextCheckMillis(maxCheckMillis, 'served'), firstCheckMillis)
    return Effect.void
  })
})
