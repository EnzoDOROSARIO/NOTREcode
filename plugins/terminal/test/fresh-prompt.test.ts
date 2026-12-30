import { assert, describe, it } from '@effect/vitest'
import { Clock, Deferred, Effect, Fiber, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { waitForFreshPrompt } from '../src/run-in-terminal.ts'

/** A fresh shell's wait over an in-memory log, resize and reader, driven by the test clock. */
const waitOn = (options: {
  readonly sizeAt: (now: number) => number
  readonly resizeAt?: (now: number) => number | undefined
  readonly answer?: (check: number) => Effect.Effect<boolean>
  readonly sized: boolean
  readonly newShellMs?: number
  readonly sizedWaitMs?: number
}) =>
  Effect.gen(function* () {
    const checks = yield* Ref.make<ReadonlyArray<number>>([])
    let count = 0
    const answer = options.answer
    const fiber = yield* Effect.forkScoped(
      waitForFreshPrompt(
        {
          printed: Clock.currentTimeMillis.pipe(Effect.map(options.sizeAt)),
          resizedAt: Clock.currentTimeMillis.pipe(Effect.map(now => options.resizeAt?.(now))),
          atPrompt: Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            count += 1
            yield* Ref.update(checks, seen => [...seen, now])

            return answer === undefined ? true : yield* answer(count - 1)
          }),
        },
        {
          sized: options.sized,
          newShellMs: options.newShellMs ?? 10_000,
          sizedWaitMs: options.sizedWaitMs ?? 2_000,
        },
      ),
    )

    return { fiber, checks: () => Ref.get(checks) }
  })

describe('the fresh terminal prompt wait', () => {
  it.effect('a resize that comes before the prompt adds no second check', () =>
    Effect.gen(function* () {
      const { fiber, checks } = yield* waitOn({
        sizeAt: now => (now >= 30 ? 5 : 0),
        resizeAt: now => (now >= 15 ? 15 : undefined),
        sized: true,
        sizedWaitMs: 5_000,
      })
      yield* TestClock.adjust(1_000)
      yield* Effect.yieldNow
      assert.isTrue(yield* Fiber.join(fiber))
      const started = yield* checks()
      assert.strictEqual(started.length, 1)
      assert.isAtLeast(started[0] ?? 0, 50)
    }),
  )

  it.effect('output during a check discards its answer and waits for a later check', () =>
    Effect.gen(function* () {
      const firstAnswer = yield* Deferred.make<boolean>()
      const { fiber, checks } = yield* waitOn({
        sizeAt: now => (now < 30 ? 0 : now < 55 ? 5 : 20),
        sized: false,
        answer: check => (check === 0 ? Deferred.await(firstAnswer) : Effect.succeed(true)),
      })
      // The first check starts at 50 ms and is answered at 60 ms; output at 55 ms lands during it.
      yield* TestClock.adjust(55)
      yield* TestClock.adjust(5)
      yield* Deferred.succeed(firstAnswer, true)
      yield* TestClock.adjust(45)
      yield* Effect.yieldNow
      assert.isUndefined(fiber.pollUnsafe(), 'must not type on the discarded answer')
      yield* TestClock.adjust(60)
      yield* Effect.yieldNow
      assert.isTrue(yield* Fiber.join(fiber))
      const started = yield* checks()
      assert.strictEqual(started.length, 2)
      assert.isAtLeast((started[1] ?? 0) - (started[0] ?? 0), 60, 'the next check starts at least 50 ms after the first ended')
    }),
  )

  it.effect('a resize after a yes requires a new check', () =>
    Effect.gen(function* () {
      const { fiber, checks } = yield* waitOn({
        sizeAt: now => (now >= 15 ? 5 : 0),
        resizeAt: now => (now >= 50 ? 50 : undefined),
        sized: true,
        sizedWaitMs: 5_000,
      })
      // The first check says yes at 35 ms; the resize at 50 ms comes before the 50 ms of quiet is over.
      yield* TestClock.adjust(80)
      yield* Effect.yieldNow
      assert.isUndefined(fiber.pollUnsafe(), 'a yes before the resize is not enough')
      assert.strictEqual((yield* checks()).length, 1)
      yield* TestClock.adjust(100)
      yield* Effect.yieldNow
      assert.isTrue(yield* Fiber.join(fiber))
      const started = yield* checks()
      assert.strictEqual(started.length, 2)
      assert.isAbove(started[1] ?? 0, 50)
      assert.isAtLeast((started[1] ?? 0) - (started[0] ?? 0), 50)
    }),
  )
})
