import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { sqlObserverStart } from '@notrecode/storage/observer-start'
import { Deferred, Effect, Exit, Layer, Queue, Result } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesSend, threadsGet } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { createThread, database, send, text } from './harness.ts'

const observing = (observer: Contribution) => definePlugin({ id: 'observer', version: '1.0.0', setup: Effect.succeed([observer]) })

const storage = Layer.provideMerge(sqlObserverStart, database)

// The chat bridge sends in a transaction; the inbox reads a sent message's thread off the send's result path.
describe('an observer of a message sent in a transaction', () => {
  it.live('can still read the thread once that transaction ended', () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<void>()
      const read = yield* Deferred.make<Exit.Exit<string, unknown>>()
      const observer = contribute(messagesSend).observe({
        name: 'watch',
        tap: event =>
          event._tag !== 'Succeeded'
            ? Effect.void
            : Deferred.await(ended).pipe(
                Effect.andThen(Kernel),
                Effect.flatMap(kernel => kernel.invoke(threadsGet, { thread: event.output.thread })),
                Effect.map(thread => thread.title),
                Effect.exit,
                Effect.flatMap(exit => Deferred.succeed(read, exit)),
              ),
      })
      const kernel = yield* makeKernelWithBus([threadsPlugin, observing(observer)])
      const sql = yield* SqlClient.SqlClient
      const thread = yield* createThread(kernel)
      yield* sql.withTransaction(send(kernel, thread.id, 'inside'))
      yield* Deferred.succeed(ended, undefined)
      assert.deepStrictEqual(yield* Deferred.await(read), Exit.succeed('Fix login'))
    }).pipe(Effect.provide(storage)),
  )

  it.live('never hears of one that was rolled back', () =>
    Effect.gen(function* () {
      const heard = yield* Queue.unbounded<unknown>()
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        observing(
          contribute(messagesSend).observe({
            name: 'watch',
            tap: event => (event._tag === 'Succeeded' ? Effect.asVoid(Queue.offer(heard, event.output.parts)) : Effect.void),
          }),
        ),
      ])
      const sql = yield* SqlClient.SqlClient
      const thread = yield* createThread(kernel)
      const undone = yield* Effect.andThen(send(kernel, thread.id, 'undone'), Effect.fail('stop' as const)).pipe(sql.withTransaction, Effect.result)
      assert.isTrue(Result.isFailure(undone))
      yield* send(kernel, thread.id, 'kept')
      assert.deepStrictEqual(yield* Queue.take(heard), [text('kept')])
    }).pipe(Effect.provide(storage)),
  )

  it.live('hears at once of one that failed, though that rolls the transaction back', () =>
    Effect.gen(function* () {
      const heard = yield* Deferred.make<string>()
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        observing(
          contribute(messagesSend).observe({
            name: 'watch',
            tap: event => (event._tag === 'Failed' ? Effect.asVoid(Deferred.succeed(heard, event.input.thread)) : Effect.void),
          }),
        ),
      ])
      const sql = yield* SqlClient.SqlClient
      assert.isTrue(Exit.isFailure(yield* Effect.exit(sql.withTransaction(send(kernel, 'no-such-thread', 'lost')))))
      assert.strictEqual(yield* Deferred.await(heard), 'no-such-thread')
    }).pipe(Effect.provide(storage)),
  )
})
