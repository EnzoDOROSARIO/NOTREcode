import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { threadsCounts, threadsFacts, threadsMark } from '../src/facts-contracts.ts'
import { makeThreadsPlugin } from '../src/index.ts'
import { createThread, database, send } from './harness.ts'

/**
 * Owner 2026-12-11: four-day-old threads still sat under Idle. A thread with no write for the settle delay
 * (`threads.settleAfterHours`, the delay `threads.housekeeping` reports) is settled: its facts say so and `threads.counts`
 * counts it under done, also with auto-archive off; pinning it or a new message takes it back out.
 */
describe('a thread settles into Done after the settle delay', () => {
  it.effect('settles at the delay, never before; a pin or a new message un-settles it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeThreadsPlugin({ settleAfter: '1 day' })])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'hello')
      const settled = kernel.invoke(threadsFacts, { threads: [thread.id] }).pipe(Effect.map(found => found.facts[0]?.settled))
      const done = kernel.invoke(threadsCounts, {}).pipe(Effect.map(counts => counts.done))

      yield* TestClock.adjust('23 hours')
      assert.isFalse(yield* settled)
      assert.strictEqual(yield* done, 0)

      yield* TestClock.adjust('1 hour')
      assert.isTrue(yield* settled)
      assert.strictEqual(yield* done, 1)

      yield* kernel.invoke(threadsMark, { thread: thread.id, pinned: true })
      assert.isFalse(yield* settled, 'pinned wins over settled')
      assert.strictEqual(yield* done, 0)
      yield* kernel.invoke(threadsMark, { thread: thread.id, pinned: false })

      yield* send(kernel, thread.id, 'back to it')
      assert.isFalse(yield* settled, 'a new message un-settles it')
      assert.strictEqual(yield* done, 0)
    }).pipe(Effect.provide(database)),
  )
})
