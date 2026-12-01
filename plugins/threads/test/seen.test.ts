import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { threadsSee, threadsSeen } from '../src/seen-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, bob, createThread, database } from './harness.ts'

/** A reader's place in a thread (`threads.seen`, `threads.see`): the caller's own, and only ever forward. */
describe("a reader's place in a thread", () => {
  it.effect('starts at 0, moves forward only, and is kept per reader', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const asAlice = withInvocation(alice)
      assert.deepStrictEqual(yield* kernel.invoke(threadsSeen, { thread: thread.id }).pipe(asAlice), { thread: thread.id, seq: 0, at: null })
      assert.strictEqual((yield* kernel.invoke(threadsSee, { thread: thread.id, seq: 5 }).pipe(asAlice)).seq, 5)
      assert.strictEqual((yield* kernel.invoke(threadsSee, { thread: thread.id, seq: 3 }).pipe(asAlice)).seq, 5, 'an older seq does not move it back')
      assert.strictEqual((yield* kernel.invoke(threadsSeen, { thread: thread.id }).pipe(withInvocation(bob))).seq, 0, "bob's place is his own")
    }).pipe(Effect.provide(database)),
  )
})
