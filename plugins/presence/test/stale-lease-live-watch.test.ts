import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { makePresencePlugin, presenceList, presenceWatch } from '@notrecode/presence'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Path, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const alice = as('alice')
const bob = as('bob')

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'presence.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

/** Opens a `messages.watch` as `who` until the scope closes; resolves once the snapshot arrived, so it is registered. */
const watchThread = (kernel: KernelShape, thread: string, who: Invocation) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<unknown>()
    yield* kernel.stream(messagesWatch, { thread }).pipe(
      Stream.provideService(CurrentInvocation, who),
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )
    yield* Queue.take(events)
  })

describe('presence.list with a stale lease and a live view', () => {
  it.effect('an open messages.watch keeps alice attended after her lease turns stale', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernelWithBus([threadsPlugin, makePresencePlugin({ ttlMillis: 10_000, staleAfterMillis: 1_500, heartbeatMillis: 1_000 })])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Live' })
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* watchThread(kernel, thread.id, alice)
          yield* kernel.invoke(presenceWatch, { thread: thread.id, via: 'web' }).pipe(withInvocation(alice))
          yield* TestClock.adjust(2_000)
          const view = yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(alice))
          assert.strictEqual(view.state, 'attended')
          assert.strictEqual(view.watching, 1)
          assert.deepStrictEqual(
            view.watchers.map(watcher => [watcher.participant, watcher.source, watcher.stale]),
            [['alice', 'subscription', false]],
          )
        }),
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a stale lease is unattended again once the view closes', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernelWithBus([threadsPlugin, makePresencePlugin({ ttlMillis: 10_000, staleAfterMillis: 1_500, heartbeatMillis: 1_000 })])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Closed' })
      yield* kernel.invoke(presenceWatch, { thread: thread.id, via: 'web' }).pipe(withInvocation(alice))
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.adjust(2_000)
          yield* watchThread(kernel, thread.id, alice)
          const open = yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(alice))
          assert.strictEqual(open.state, 'attended')
        }),
      )
      const closed = yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(closed.state, 'unattended')
      assert.deepStrictEqual(
        closed.watchers.map(watcher => [watcher.participant, watcher.source, watcher.stale]),
        [['alice', 'lease', true]],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a stale lease with a live view and a fresh lease both stay listed', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernelWithBus([threadsPlugin, makePresencePlugin({ ttlMillis: 10_000, staleAfterMillis: 1_500, heartbeatMillis: 1_000 })])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Apart' })
      yield* kernel.invoke(presenceWatch, { thread: thread.id, via: 'web' }).pipe(withInvocation(alice))
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.adjust(2_000)
          yield* watchThread(kernel, thread.id, alice)
          yield* kernel.invoke(presenceWatch, { thread: thread.id, via: 'cli' }).pipe(withInvocation(bob))
          const both = yield* kernel.invoke(presenceList, { thread: thread.id }).pipe(withInvocation(alice))
          assert.strictEqual(both.state, 'attended')
          assert.deepStrictEqual(
            both.watchers.map(watcher => [watcher.participant, watcher.source, watcher.stale]),
            [
              ['bob', 'lease', false],
              ['alice', 'subscription', false],
            ],
          )
          assert.strictEqual(both.watching, 2)
        }),
      )
    }).pipe(Effect.provide(database)),
  )
})
