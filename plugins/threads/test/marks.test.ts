import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { threadsFacts, threadsMark } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { threadsSee } from '../src/seen-contracts.ts'
import { agent, alice, bob, createThread, database, send } from './harness.ts'

/** A reader's own marks on a thread (`threads.mark`), read back with the row's facts. */
describe("a reader's marks on a thread", () => {
  it.effect('pins, marks done and snoozes for the caller only; done holds until someone else posts', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'hello')
      const asAlice = withInvocation(alice)
      const factsOf = (as: typeof alice) =>
        kernel.invoke(threadsFacts, { threads: [thread.id] }).pipe(
          withInvocation(as),
          Effect.map(found => found.facts[0]),
        )
      // Far enough ahead that the snooze holds whenever the test runs.
      const later = Date.UTC(2100, 0, 1)
      assert.deepStrictEqual(yield* kernel.invoke(threadsMark, { thread: thread.id, pinned: true, done: true, snoozedUntil: later }).pipe(asAlice), {
        thread: thread.id,
        pinned: true,
        done: true,
        snoozedUntil: later,
      })
      assert.deepInclude(yield* factsOf(alice), { pinned: true, done: true, snoozedUntil: later })
      assert.deepInclude(yield* factsOf(bob), { pinned: false, done: false, snoozedUntil: null }, "bob's list is his own")
      // A field left out stays as it was.
      assert.deepInclude(yield* kernel.invoke(threadsMark, { thread: thread.id, snoozedUntil: null }).pipe(asAlice), {
        pinned: true,
        done: true,
        snoozedUntil: null,
      })
      // Alice posting keeps it done; someone else posting reopens it.
      yield* send(kernel, thread.id, 'one more note', alice)
      assert.isTrue((yield* factsOf(alice))?.done)
      yield* send(kernel, thread.id, 'an answer', agent)
      assert.isFalse((yield* factsOf(alice))?.done)
      // Mark unread: alice reads to the end, then asks for the thread unread again.
      yield* kernel.invoke(threadsSee, { thread: thread.id, seq: 99 }).pipe(asAlice)
      assert.isFalse((yield* factsOf(alice))?.unread)
      yield* kernel.invoke(threadsMark, { thread: thread.id, unread: true }).pipe(asAlice)
      assert.isTrue((yield* factsOf(alice))?.unread, 'the newest message from someone else is unread again')
    }).pipe(Effect.provide(database)),
  )
})
