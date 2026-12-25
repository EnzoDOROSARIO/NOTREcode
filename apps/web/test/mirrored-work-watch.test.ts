// @vitest-environment happy-dom
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsWatch } from '@notrecode/runs/contracts'
import { type Thread, threadsWatch } from '@notrecode/threads/contracts'
import { emptyFacts, threadsFacts } from '@notrecode/threads/facts'
import { openThread, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Ref, Stream } from 'effect'

/**
 * Owner 2026-12-19: a subagent thread's view followed its parent with `threads.watch {}`, whose snapshot is every
 * thread of the installation. It only reacts to upserts of two threads, so it asks for no snapshot at all.
 * 2026-12-25: a subagent at work posts step after step, and each one read the thread's row of `threads.facts` again.
 */

const owner: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }

const threadOf = (id: string): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'alice', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

/** The subscriptions of an open thread that read its row of `threads.facts`, by key. */
const factsKeys: ReadonlyArray<string | undefined> = ['facts', 'background', 'mirrored']

/** An open thread's facts subscriptions against a served fixture: what they read, watch and say, and a way to change a thread. */
const opened = Effect.fn(function* (parent: string | null) {
  const reads = yield* Ref.make(0)
  const watchedLimits = yield* Ref.make<ReadonlyArray<number | undefined>>([])
  const changed = yield* Queue.unbounded<string>()
  const said = yield* Queue.unbounded<string>()
  const plugin = definePlugin({
    id: 'open-thread-facts-fixture',
    version: '1.0.0',
    operations: [threadsFacts, threadsWatch, runsWatch],
    setup: Effect.succeed([
      contribute(threadsFacts).impl({
        name: 'impl',
        run: input =>
          Effect.as(
            Ref.update(reads, count => count + 1),
            { facts: input.threads.map(thread => ({ ...emptyFacts(thread), parent })) },
          ),
      }),
      contribute(threadsWatch).impl({
        name: 'impl',
        run: input =>
          Stream.make({ _tag: 'Snapshot' as const, threads: [] }).pipe(
            Stream.onStart(Ref.update(watchedLimits, limits => [...limits, input.limit])),
            Stream.concat(Stream.fromQueue(changed).pipe(Stream.map(id => ({ _tag: 'Upserted' as const, thread: threadOf(id) })))),
          ),
      }),
      contribute(runsWatch).impl({ name: 'impl', run: () => Stream.never }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const server = yield* serve({ expose: [threadsFacts.id, threadsWatch.id, runsWatch.id], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([['alice-token', owner]]))),
  )
  const client = yield* connect(server.wsUrl, { token: 'alice-token' })
  const model = openThread(ThreadViewPart.init().model, 'sub', 'Subagent', undefined)
  yield* Effect.forEach(
    ThreadViewPart.subscriptions(model, message => message).filter(each => factsKeys.includes(each.key.split(':')[0])),
    each =>
      each.stream.pipe(
        Stream.runForEach(message => Queue.offer(said, message._tag)),
        Effect.provideService(KernelClient, KernelClient.of(client)),
        Effect.forkScoped,
      ),
  )
  const bothSaid = Effect.map(Effect.all([Queue.take(said), Queue.take(said)]), tags => tags.toSorted())

  return { reads, watchedLimits, changed, bothSaid }
})

const both = ['ReceivedBackgroundJobs', 'ReceivedMirroredWork']

describe('an open thread following its own facts', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('reads its row once for its background jobs and its mirrored work', () =>
      Effect.gen(function* () {
        const open = yield* opened(null)
        assert.deepStrictEqual(yield* open.bothSaid, both)
        assert.strictEqual(yield* Ref.get(open.reads), 1)
        assert.deepStrictEqual(yield* Ref.get(open.watchedLimits), [], 'a thread with no parent does not watch the thread list')
      }),
    )

    it.effect('watches the thread list without its snapshot, and reads once more for a burst of changes to it and its parent', () =>
      Effect.gen(function* () {
        const open = yield* opened('parent')
        assert.deepStrictEqual(yield* open.bothSaid, both)
        yield* Queue.offerAll(open.changed, ['elsewhere', 'parent', 'sub', 'sub', 'parent'])
        const said = yield* open.bothSaid
        assert.strictEqual(yield* Ref.get(open.reads), 2)
        assert.deepStrictEqual(said, both)
        assert.deepStrictEqual(yield* Ref.get(open.watchedLimits), [0])
      }),
    )
  })
})
