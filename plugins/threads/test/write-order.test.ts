import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Context, Effect, Exit, Fiber, Result } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesList, threadsGet, threadsRename } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database, send, texts, watchMessages } from './harness.ts'

describe('a message sent inside its caller’s transaction', () => {
  // The chat bridge records a missed message this way; the rename holds the write order and waits for the database.
  it.live('is stored while another change of a thread waits for the database', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const sql = yield* SqlClient.SqlClient
      const thread = yield* createThread(kernel)
      const renaming = yield* sql.withTransaction(
        Effect.gen(function* () {
          const waiting = yield* kernel.invoke(threadsRename, { thread: thread.id, title: 'Renamed' }).pipe(
            withInvocation(alice),
            // Another request: it does not run in this transaction.
            Effect.updateContext((context: Context.Context<never>) => Context.omit(sql.transactionService)(context)),
            Effect.forkChild({ startImmediately: true }),
          )
          yield* send(kernel, thread.id, 'inside')

          return waiting
        }),
      )
      yield* Fiber.join(renaming)
      assert.strictEqual((yield* kernel.invoke(threadsGet, { thread: thread.id })).title, 'Renamed')
      assert.lengthOf((yield* kernel.invoke(messagesList, { thread: thread.id })).messages, 1)
    }).pipe(Effect.provide(database)),
  )

  it.live('is announced only once that transaction commits', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const sql = yield* SqlClient.SqlClient
      const thread = yield* createThread(kernel)
      const watched = yield* watchMessages(kernel, { thread: thread.id })
      const undone = yield* Effect.andThen(send(kernel, thread.id, 'undone'), Effect.fail('stop' as const)).pipe(sql.withTransaction, Effect.result)
      assert.isTrue(Result.isFailure(undone))
      yield* send(kernel, thread.id, 'kept')
      assert.deepStrictEqual(texts(yield* watched.next), ['kept'])
    }).pipe(Effect.provide(database)),
  )
})

describe('a message whose sender is interrupted', () => {
  /** The real client, whose transactions interrupt their fiber as soon as they have committed while `armed`. */
  const interruptingAfterCommit = (sql: SqlClient.SqlClient, state: { armed: boolean }): SqlClient.SqlClient => {
    const withTransaction: SqlClient.SqlClient['withTransaction'] = effect =>
      Effect.tap(sql.withTransaction(effect), () => (state.armed ? Effect.interrupt : Effect.void))

    return new Proxy(sql, { get: (target, key: keyof SqlClient.SqlClient) => (key === 'withTransaction' ? withTransaction : target[key]) })
  }

  it.live('right after the commit is announced all the same', () =>
    Effect.gen(function* () {
      const state = { armed: false }
      const client = interruptingAfterCommit(yield* SqlClient.SqlClient, state)
      const kernel = yield* makeKernelWithBus([threadsPlugin]).pipe(Effect.provideService(SqlClient.SqlClient, client))
      const thread = yield* createThread(kernel)
      const watched = yield* watchMessages(kernel, { thread: thread.id })
      state.armed = true
      const sender = yield* Effect.forkChild(send(kernel, thread.id, 'stored'))
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(sender)))
      state.armed = false
      assert.deepStrictEqual(texts(yield* watched.next), ['stored'])
    }).pipe(Effect.provide(database)),
  )

  it.live('while its caller’s transaction commits is announced all the same', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const sql = yield* SqlClient.SqlClient
      const thread = yield* createThread(kernel)
      const watched = yield* watchMessages(kernel, { thread: thread.id })
      const sender = yield* Effect.withFiber<void>(fiber => sql.afterCommit(Effect.sync(() => fiber.interruptUnsafe()))).pipe(
        Effect.andThen(send(kernel, thread.id, 'stored')),
        sql.withTransaction,
        Effect.andThen(Effect.never),
        Effect.forkChild,
      )
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(sender)))
      assert.deepStrictEqual(texts(yield* watched.next), ['stored'])
    }).pipe(Effect.provide(database)),
  )
})
