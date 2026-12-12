import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'

import { Effect, Queue, Stream } from 'effect'
import { createPage, createSpace, database, plugins, renamePage, settle, watchSpace } from './harness.ts'

describe('spaces: watch', () => {
  it.effect('a second kernel on the same database sees a change in the space it follows, and no other space', () =>
    Effect.gen(function* () {
      const writer = yield* makeKernelWithBus(plugins())
      const reader = yield* makeKernelWithBus(plugins())
      yield* createSpace(writer, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(writer, { space: 'launch', title: 'Plan', text: 'Ship.\n' })

      // The stream starts at the bus head, so it is opened before the changes it must see: fork the reader's feed into a
      // queue, let it subscribe, then act.
      const changes = yield* Queue.unbounded<{ readonly spaceId: string; readonly pageId: string | null; readonly kind: string }>()
      yield* Effect.forkScoped(Stream.runForEach(watchSpace(reader, 'launch'), change => Queue.offer(changes, change)))
      yield* settle()

      yield* renamePage(writer, { page: 'launch/plan', title: 'The plan' })
      const first = yield* Queue.take(changes)
      assert.strictEqual(first.kind, 'renamed')
      assert.isNotNull(first.pageId, 'a page change names its page')

      // A change of another space never reaches this watcher: the filter is the space it follows.
      yield* createSpace(writer, { title: 'Hiring', scope: { kind: 'team' } })
      yield* createPage(writer, { space: 'hiring', title: 'Loop', text: 'A long loop.\n' })
      yield* renamePage(writer, { page: 'hiring/loop', title: 'The loop' })
      yield* settle()
      assert.strictEqual(yield* Queue.size(changes), 0, 'nothing of the other space arrived')

      yield* renamePage(writer, { page: 'launch/plan', title: 'Plan again' })
      const second = yield* Queue.take(changes)
      assert.strictEqual(second.spaceId, first.spaceId)
      assert.strictEqual(second.kind, 'renamed')
    }).pipe(Effect.provide(database), Effect.scoped),
  )

  it.effect('watching a space that does not exist fails with a hint, without a stream', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      const failed = yield* Effect.exit(Stream.runHead(watchSpace(kernel, 'nope')))
      assert.include(JSON.stringify(failed), 'SpaceNotFound')
    }).pipe(Effect.provide(database), Effect.scoped),
  )
})
