// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Stream } from 'effect'
import { FocusedThread } from '@notrecode/web-plugin/focused-thread'
import { focusedThreadAttribute } from '@notrecode/web-plugin/page-focus'

const write = (threadId: string) => document.documentElement.setAttribute(focusedThreadAttribute, threadId)

/** The page's focused thread as any view reads it: the value now first, then each change, an unchanged one never. */
describe('the focused thread', () => {
  it.effect('starts a reader on the value now, then hands it each change once', () =>
    Effect.gen(function* () {
      write('thread-a')
      const focused = yield* FocusedThread
      const seen = yield* focused.changes.pipe(Stream.take(3), Stream.runCollect, Effect.forkChild)
      yield* Effect.yieldNow
      write('thread-a')
      write('thread-b')
      yield* Effect.promise(() => Promise.resolve())
      write('')
      assert.deepStrictEqual([...(yield* Fiber.join(seen))], ['thread-a', 'thread-b', ''])
      assert.strictEqual(focused.current(), '')
    }).pipe(Effect.provide(FocusedThread.layer)),
  )
})
