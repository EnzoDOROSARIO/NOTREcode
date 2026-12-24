import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { threadsArchive } from '../src/contracts.ts'
import { CountsMoves } from '../src/counts-moves.ts'
import { threadsCountsChanges, threadsMark } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { agent, alice, createThread, database, send } from './harness.ts'

/** `threads.countsChanges`: what makes the sidebar count again. A turn writes a message per step; one of them moves a count. */
describe('threads.countsChanges', () => {
  it.effect('a turn of ten messages is announced once, and the rest of it once more within ten seconds', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const other = yield* createThread(kernel, { title: 'Other' })
      const heard = yield* Queue.unbounded<unknown>()
      yield* kernel.stream(threadsCountsChanges, {}).pipe(
        Stream.provideService(CurrentInvocation, alice),
        Stream.runForEach(change => Queue.offer(heard, change)),
        Effect.forkScoped({ startImmediately: true }),
      )
      // The reader's own mark is the first change heard: the feed is open from here on.
      yield* Effect.yieldNow
      yield* kernel.invoke(threadsMark, { thread: thread.id, pinned: true }).pipe(withInvocation(alice))
      yield* Queue.take(heard)

      yield* Effect.forEach(
        Array.from({ length: 10 }, (_, step) => step),
        step => send(kernel, thread.id, `step ${step}`, agent),
        { discard: true },
      )
      // Archiving is a change behind the ten on the same feed: once it is heard, so were they.
      yield* kernel.invoke(threadsArchive, { thread: other.id }).pipe(withInvocation(alice))
      yield* Queue.take(heard)
      yield* Queue.take(heard)
      assert.strictEqual(yield* Queue.size(heard), 0, 'the first message and the archive, not one per message')

      yield* send(kernel, thread.id, 'one more', agent)
      yield* TestClock.adjust('10 seconds')
      yield* Queue.take(heard)
      yield* TestClock.adjust('30 seconds')
      assert.strictEqual(yield* Queue.size(heard), 0, 'nothing was written since: nothing is announced')
    }).pipe(Effect.provide(database)),
  )
})

describe('CountsMoves', () => {
  const settleAfter = 1_000
  const message = (author: string, at: number, thread = 't') => ({ _tag: 'Message', thread, author, at }) as const

  it("only the first message by someone else after the reader's last mark moves their counts", () => {
    const moves = CountsMoves.forReader({ reader: 'alice', settleAfter })
    assert.deepStrictEqual([moves(message('claude', 1)), moves(message('claude', 2)), moves(message('alice', 3))], [true, false, false])
    assert.isTrue(moves({ _tag: 'Reader' }))
    assert.deepStrictEqual([moves(message('claude', 4)), moves(message('claude', 5))], [true, false], 'read again, it can turn unread again')
  })

  it("the reader's own message leaves the thread read: the answer to it still moves the counts", () => {
    const moves = CountsMoves.forReader({ reader: 'alice', settleAfter })
    assert.deepStrictEqual([moves(message('alice', 1)), moves(message('alice', 2)), moves(message('claude', 3))], [true, false, true])
  })

  it('a thread that had time to settle, changed otherwise, or is another one moves them', () => {
    const moves = CountsMoves.forReader({ reader: 'alice', settleAfter })
    moves(message('claude', 1))
    assert.isTrue(moves(message('claude', 1_001)), 'it had settled')
    assert.isTrue(moves(message('claude', 1_002, 'u')), 'another thread')
    assert.isTrue(moves({ _tag: 'Thread', thread: 't' }))
    assert.isTrue(moves(message('claude', 1_003)))
  })
})
