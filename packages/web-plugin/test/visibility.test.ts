// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { waitUntilVisible } from '../src/visibility.ts'

/**
 * A hidden tab does not start new server polls: every visibility-gated poll waits until the person looks at the tab
 * again, then resumes.
 */
describe('page visibility', () => {
  it.effect('waitUntilVisible waits while the page is hidden and resumes once it is visible', () =>
    Effect.gen(function* () {
      let state: 'hidden' | 'visible' = 'hidden'
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const done = yield* Ref.make(false)
          const waiting = yield* waitUntilVisible.pipe(Effect.andThen(Ref.set(done, true)), Effect.forkChild)
          yield* TestClock.adjust('1 second')
          assert.isFalse(yield* Ref.get(done), 'the wait is still open while the tab is hidden')
          state = 'visible'
          yield* TestClock.adjust('1 second')
          yield* Fiber.join(waiting)
          assert.isTrue(yield* Ref.get(done), 'the wait finished once the tab was visible')
        }),
        Effect.sync(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
        }),
      )
    }),
  )
})
