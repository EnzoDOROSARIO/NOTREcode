import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { messagesList, messagesSend, threadsCreate, threadsList } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { agent, alice, bob, database, text, twoConnections } from './harness.ts'

/**
 * The first message of a new thread is sent again under its press's key when no answer came (owner 2026-12-24): one press
 * is one thread with one message, however often the page sends it.
 */

const input = { title: 'Fix login', message: 'Fix login', idempotencyKey: 'send-1' }

describe('threads.create under a key', () => {
  /** The create sent twice, the second time to a server that remembers no call of the one that answered the first. */
  const sentTwice = Effect.gen(function* () {
    const [before, after] = yield* twoConnections
    const create = Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])

      return { kernel, thread: yield* kernel.invoke(threadsCreate, input).pipe(withInvocation(alice)) }
    })
    const first = yield* create.pipe(Effect.provide(before))
    const second = yield* create.pipe(Effect.provide(after))

    return { first: first.thread, second: second.thread, kernel: second.kernel, after }
  })

  it.effect('Send again never makes a second thread, also after the server restarted', () =>
    Effect.gen(function* () {
      const { first, second, kernel, after } = yield* sentTwice
      assert.strictEqual(second.id, first.id)
      const { threads } = yield* kernel.invoke(threadsList, {}).pipe(Effect.provide(after))
      assert.deepStrictEqual(
        threads.map(thread => thread.id),
        [first.id],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('Send again never posts the message twice, also when the page then sends it into the thread itself', () =>
    Effect.gen(function* () {
      const { first, kernel, after } = yield* sentTwice
      const posted = kernel.invoke(messagesList, { thread: first.id }).pipe(
        Effect.map(page => page.messages.length),
        Effect.provide(after),
      )
      assert.strictEqual(yield* posted, 1)
      yield* kernel
        .invoke(messagesSend, { thread: first.id, parts: [text('Fix login')], idempotencyKey: 'send-1' })
        .pipe(withInvocation(alice), Effect.provide(after))
      assert.strictEqual(yield* posted, 1)
    }).pipe(Effect.scoped),
  )

  it.effect("another key, another person's same key, an agent's call and a call without one each make their own", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const calls = [
        [input, alice],
        [{ ...input, idempotencyKey: 'send-2' }, alice],
        [input, bob],
        [input, agent],
        [{ title: 'Fix login' }, alice],
        [{ title: 'Fix login' }, alice],
      ] as const
      const ids = yield* Effect.forEach(calls, ([asked, as]) =>
        kernel.invoke(threadsCreate, asked).pipe(
          withInvocation(as),
          Effect.map(thread => thread.id),
        ),
      )
      assert.strictEqual(new Set(ids).size, calls.length)
    }).pipe(Effect.provide(database)),
  )
})
