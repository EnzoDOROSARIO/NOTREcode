import { assert, describe, it } from '@effect/vitest'
import { type InvokeError } from '@notrecode/kernel/errors'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { messagesSend, threadsCreate, threadsRename } from '@notrecode/threads/contracts'
import { Cause, Clock, Deferred, Effect, Fiber, FileSystem, Path, PubSub, Queue, Ref, Schema, Scope, Stream } from 'effect'
import { type HostRecord, capabilitiesAccept, capabilitiesGrant, resourcesAnnounce } from '../src/contracts.ts'
import { type Installation, startInstallation } from '../src/node.ts'
import { type PeerError } from '../src/peer-contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import {
  SharedEventRefused,
  SharedEventSources,
  SharedSelector,
  SharedSourceConflict,
  type SharedEvent,
  type SharedEventSource,
  SharedEvents,
  eventsSharedWatch,
} from '../src/shared-events.ts'
import { invocationOf, text } from './harness.ts'

/**
 * A resource whose changes need no authorization to *name*: the topics a shared watch may subscribe to, and the
 * invalidations it carries, are the whole of this contract. A change is one `Changed` the reader answers by re-reading
 * through the operation that already authorizes it, so nothing but a resource id, a topic id and a cursor ever travels.
 */

/** What a peer's grant carries: the watch itself, bundled with the verbs a reader re-reads with. */
const sharedOperations = ['peers.events.watch', 'messages.watch', 'threads.get'] as const

type SharedWatchFailure = SharedEventRefused | PeerError | InvokeError | Cause.Done

interface SharedWatch {
  readonly take: Effect.Effect<SharedEvent, SharedWatchFailure>
  /** The next `count` invalidations, in delivery order. */
  readonly until: (count: number) => Effect.Effect<ReadonlyArray<SharedEvent>, SharedWatchFailure>
  /** Stops the subscriber, as a peer that closed its window would. */
  readonly close: Effect.Effect<void>
}

/**
 * Subscribes to the shared topics of one resource the way a caller's view does, through `federation.events.watch`: on this
 * installation that routes to the peer hosting the resource, and the elements are the typed invalidations.
 */
const watchShared = (
  installation: Installation,
  participant: Invocation['participant'],
  resource: string,
  topics: readonly [string, ...Array<string>],
): Effect.Effect<SharedWatch, never, Scope.Scope> =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<SharedEvent, SharedWatchFailure>()
    const fiber = yield* installation.kernel.stream(eventsSharedWatch, { resource, topics }).pipe(
      Stream.provideService(CurrentInvocation, invocationOf(participant)),
      Stream.runForEach(event => Queue.offer(queue, event)),
      // A stream failure must reach the queue, or a test would hang instead of reporting the error.
      Effect.catch(error => Queue.fail(queue, error)),
      Effect.forkScoped,
    )

    const until = (count: number) =>
      Effect.gen(function* () {
        const seen: Array<SharedEvent> = []
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- reads the stream in delivery order
        while (seen.length < count) seen.push(yield* Queue.take(queue))

        return seen
      })
    return { take: Queue.take(queue), until, close: Fiber.interrupt(fiber) }
  })

/** The events a watch receives before one matches: each still names the one resource it was granted. */
const nextMatching = (watch: SharedWatch, resource: string, match: (event: SharedEvent) => boolean): Effect.Effect<SharedEvent, SharedWatchFailure> =>
  Effect.gen(function* () {
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- reads the stream in delivery order
    while (true) {
      const event = yield* watch.take
      assert.strictEqual(event.resource, resource)
      if (match(event)) return event
    }
  })

const temporaryDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-shared-events-' })

  return { path, directory }
})

/** One installation with the shared-event plugin mounted, for the source-level half of the contract. */
const startSourced = (options: Parameters<typeof SharedEvents.plugin>[0] = {}) =>
  Effect.gen(function* () {
    const { path, directory } = yield* temporaryDirectory
    return yield* startInstallation({
      databasePath: path.join(directory, 'sourced.sqlite'),
      plugins: [SharedEvents.plugin(options)],
    })
  })

/** An owner and two peers, each with the plugin mounted, so a caller routes and the owner serves. */
const startSharedTrio = (options: Parameters<typeof SharedEvents.plugin>[0] = {}) =>
  Effect.gen(function* () {
    const { path, directory } = yield* temporaryDirectory
    const start = (name: string) => startInstallation({ databasePath: path.join(directory, `${name}.sqlite`), plugins: [SharedEvents.plugin(options)] })
    const a = yield* start('a')
    const b = yield* start('b')
    const c = yield* start('c')

    return { a, b, c }
  })

/** Announces the owner-signed host record of a resource this installation hosts, as `threads.create` does for a thread. */
const announce = (installation: Installation, resource: string) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    const record: HostRecord = { resource, installation: installation.did, url: installation.url, version: 1, issuedAt: at }
    yield* installation.kernel.invoke(resourcesAnnounce, { record, signature: yield* installation.identity.sign(record) })
  })

const localCaller = (installation: Installation) => invocationOf({ id: installation.did, kind: 'human' })

const localWatch = (installation: Installation, resource: string, topics: readonly [string, ...Array<string>]) =>
  installation.kernel.stream(eventsSharedWatch, { resource, topics }).pipe(Stream.provideService(CurrentInvocation, localCaller(installation)))

const grantOn = (owner: Installation, resource: string, grantee: string, operations: readonly [string, ...Array<string>]) =>
  owner.kernel.invoke(capabilitiesGrant, { resource, grantee, operations, ttlMs: 60_000 })

/** A source a composition root registers: a topic of a second resource kind, fed by a real Effect pub/sub. */
const pubSubSource = (options: {
  readonly topic: string
  readonly resourceKind: string
  readonly changes: PubSub.PubSub<{ readonly _tag: 'Changed' }>
  readonly onOpen?: Effect.Effect<void> | undefined
  readonly onClose?: Effect.Effect<void> | undefined
}): SharedEventSource => ({
  topic: options.topic,
  resourceKind: options.resourceKind,
  open: () =>
    Stream.concat(Stream.make({ _tag: 'Snapshot' as const }), Stream.fromPubSub(options.changes)).pipe(
      Stream.tap(() => options.onOpen ?? Effect.void),
      Stream.ensuring(options.onClose ?? Effect.void),
    ),
})

describe.concurrent('federation: a shared watch fans a domain change out to authorized installations', () => {
  it.live(
    'fan a domain change to two authorized installations',
    () =>
      Effect.gen(function* () {
        const { a, b, c } = yield* startSharedTrio()
        const bob = yield* b.participant('bob')
        const carol = yield* c.participant('carol')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'shared feed' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const unpublished = yield* a.kernel.invoke(threadsCreate, { title: 'not shared' })
        const unshared = ResourceIds.of({ owner: a.did, thread: unpublished.id })
        yield* b.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, bob.id, sharedOperations))
        yield* c.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, carol.id, sharedOperations))
        // A message on a thread nobody granted, published before anyone subscribes: it must never reach either watch.
        yield* a.kernel.invoke(messagesSend, { thread: unshared, parts: [text('private')] })

        const bobWatch = yield* watchShared(b, bob, resource, ['thread', 'messages'])
        const carolWatch = yield* watchShared(c, carol, resource, ['thread', 'messages'])

        // One fresh invalidation per topic, carrying the resource and the topic and nothing else.
        for (const watch of [bobWatch, carolWatch]) {
          const opened = yield* watch.until(2)
          assert.deepStrictEqual(opened.map(event => event.topic).sort(), ['messages', 'thread'])
          for (const event of opened) {
            assert.strictEqual(event._tag, 'Snapshot')
            assert.strictEqual(event.resource, resource)
          }
        }

        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('on the shared thread')] })
        for (const watch of [bobWatch, carolWatch]) {
          const event = yield* nextMatching(watch, resource, seen => seen._tag === 'Changed' && seen.topic === 'messages')
          // The values behind an invalidation stay behind: the reader re-reads them through `messages.list`.
          assert.deepStrictEqual(Object.keys(event).sort(), ['_tag', 'cursor', 'resource', 'topic'])
        }

        // A message on the unshared thread produces no frame: every event either consumer sees, before and after it,
        // names the one resource the grant covers.
        yield* a.kernel.invoke(messagesSend, { thread: unshared, parts: [text('still private')] })
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('second shared')] })
        for (const watch of [bobWatch, carolWatch]) {
          yield* nextMatching(watch, resource, seen => seen._tag === 'Changed' && seen.topic === 'messages')
        }

        // The thread topic invalidates when the thread itself changes, without a cursor of its own.
        yield* a.kernel.invoke(threadsRename, { thread: thread.id, title: 'renamed' })
        for (const watch of [bobWatch, carolWatch]) {
          const event = yield* nextMatching(watch, resource, seen => seen._tag === 'Changed' && seen.topic === 'thread')
          assert.deepStrictEqual(Object.keys(event).sort(), ['_tag', 'resource', 'topic'])
        }
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    30_000, // three installations, each with its own sqlite file and loopback peer app
  )

  it.live(
    'a reconnected watch starts on a fresh invalidation and replays nothing',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startSharedTrio()
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'reconnect' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* b.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, bob.id, sharedOperations))

        const first = yield* watchShared(b, bob, resource, ['messages'])
        assert.strictEqual((yield* first.take)._tag, 'Snapshot')
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('before reconnect')] })
        assert.strictEqual((yield* first.take)._tag, 'Changed')
        yield* first.close

        const second = yield* watchShared(b, bob, resource, ['messages'])
        assert.strictEqual((yield* second.take)._tag, 'Snapshot')
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('after reconnect')] })
        const recovered = yield* second.take
        // The fresh invalidation stands for the gap: the reader re-reads, and no old change is replayed on top.
        assert.strictEqual(recovered._tag, 'Changed')
        assert.strictEqual(recovered.topic, 'messages')
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('and one more')] })
        assert.strictEqual((yield* second.take)._tag, 'Changed')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    30_000, // two installations and a signed watch that closes and reopens
  )

  it.live(
    'a subscriber without the watch grant gets no frame',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startSharedTrio()
        const dave = yield* b.participant('dave')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'denied' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        // A real grant on the exact resource, holding the verb a reader re-reads with and not the watch itself.
        yield* b.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, dave.id, ['messages.watch']))

        const denied = yield* watchShared(b, dave, resource, ['messages'])
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('not for dave')] })
        const answer = yield* Effect.result(denied.take)
        assert.strictEqual(answer._tag, 'Failure')
        if (answer._tag === 'Failure') assert.strictEqual(answer.failure._tag, 'OperationDenied')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    30_000, // two installations and a refusal that has to cross the peer app
  )

  it.live(
    'a slow peer never blocks a fast one',
    () =>
      Effect.gen(function* () {
        const { a, b, c } = yield* startSharedTrio()
        const bob = yield* b.participant('bob')
        const carol = yield* c.participant('carol')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'one slow peer' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* b.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, bob.id, sharedOperations))
        yield* c.kernel.invoke(capabilitiesAccept, yield* grantOn(a, resource, carol.id, sharedOperations))

        const slow = yield* watchShared(b, bob, resource, ['messages'])
        const fast = yield* watchShared(c, carol, resource, ['messages'])
        assert.strictEqual((yield* slow.take)._tag, 'Snapshot')
        assert.strictEqual((yield* fast.take)._tag, 'Snapshot')

        const sent = Array.from({ length: 20 }, (_, index) => `m${index + 1}`)
        yield* Effect.forEach(sent, value => a.kernel.invoke(messagesSend, { thread: resource, parts: [text(value)] }), {
          discard: true,
        })

        // The fast peer is served while the slow one reads nothing at all: each subscriber owns its own source.
        const seen = yield* fast.until(sent.length)
        const cursors = seen.map(event => (event._tag === 'Changed' ? Number(event.cursor) : -1))
        // Every write exactly once, in order: no duplicate, no gap and no frame the slow peer never read.
        const first = cursors.at(0) ?? -1
        assert.deepStrictEqual(
          cursors,
          Array.from({ length: sent.length }, (_, index) => first + index),
        )
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    30_000, // three installations, twenty writes and two independent peer watches
  )
})

describe.concurrent('federation: the shared-event bridge', () => {
  it.live(
    'a thread watcher starts from the source snapshot and reports resync',
    () =>
      Effect.gen(function* () {
        // A fanout queue wide enough that nothing below can be a shed backlog: every `Resync` here is the source's own.
        const a = yield* startSourced({ capacity: 64 })
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'watched thread' })
        const other = yield* a.kernel.invoke(threadsCreate, { title: 'unrelated thread' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const watch = yield* watchShared(a, { id: a.did, kind: 'human' }, resource, ['thread'])
        const rename = (id: string, title: string) => a.kernel.invoke(threadsRename, { thread: id, title })

        // The watch subscribes before it reads, so its first invalidation is that read: a bare `Snapshot`, carrying no
        // row of the installation's thread list.
        assert.deepStrictEqual(yield* watch.take, { _tag: 'Snapshot', resource, topic: 'thread' })

        // A change of exactly this thread is one bare `Changed`, and another thread's upsert is dropped rather than
        // forwarded: every frame this watch carries names the one resource the caller is authorized for.
        yield* rename(other.id, 'noise before the change')
        yield* rename(thread.id, 'renamed')
        assert.deepStrictEqual(yield* nextMatching(watch, resource, seen => seen._tag === 'Changed'), {
          _tag: 'Changed',
          resource,
          topic: 'thread',
        })

        // The source can no longer resume: `threads.watch` restarts on a generation change and re-reads the whole list
        // instead of the changes it missed. The reader must be told to re-read — one bare `Resync` naming why — and
        // never handed the snapshot the source re-read.
        yield* a.kernel.refresh()
        assert.deepStrictEqual(yield* watch.take, { _tag: 'Resync', resource, topic: 'thread', reason: 'lag' })

        // And the topic keeps working once it resynced: the next change of this thread is one `Changed` again.
        yield* rename(thread.id, 'after the resync')
        assert.deepStrictEqual(yield* watch.take, { _tag: 'Changed', resource, topic: 'thread' })
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    30_000, // one installation, a real bus and the generation swap that restarts the source's watch
  )

  it.live(
    'serves a topic of a second resource kind from a registered pub/sub source, once per subscriber',
    () =>
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<{ readonly _tag: 'Changed' }>()
        const a = yield* startSourced({ sources: [pubSubSource({ topic: 'pool', resourceKind: 'pool', changes })] })
        const resource = ResourceIds.of({ owner: a.did, kind: 'pool', id: 'pool-1' })
        yield* announce(a, resource)

        const first = yield* watchShared(a, { id: a.did, kind: 'human' }, resource, ['pool'])
        const second = yield* watchShared(a, { id: a.did, kind: 'human' }, resource, ['pool'])
        assert.strictEqual((yield* first.take)._tag, 'Snapshot')
        assert.strictEqual((yield* second.take)._tag, 'Snapshot')

        yield* Effect.forEach(Array.from({ length: 3 }), () => PubSub.publish(changes, { _tag: 'Changed' as const }), { discard: true })
        for (const watch of [first, second]) {
          const seen = yield* watch.until(3)
          assert.deepStrictEqual(
            seen.map(event => event._tag),
            ['Changed', 'Changed', 'Changed'],
          )
          for (const event of seen) {
            assert.strictEqual(event.topic, 'pool')
            assert.strictEqual(event.resource, resource)
          }
        }
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // one installation and two local subscribers
  )

  it.live(
    'sheds a lagging backlog for one Resync instead of growing',
    () =>
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<{ readonly _tag: 'Changed' }>()
        const a = yield* startSourced({ sources: [pubSubSource({ topic: 'pool', resourceKind: 'pool', changes })], capacity: 2 })
        const resource = ResourceIds.of({ owner: a.did, kind: 'pool', id: 'pool-2' })
        yield* announce(a, resource)

        const pull = yield* Stream.toPull(localWatch(a, resource, ['pool']))
        assert.strictEqual((yield* pull)[0]?._tag, 'Snapshot')
        yield* Effect.forEach(Array.from({ length: 12 }), () => PubSub.publish(changes, { _tag: 'Changed' as const }), { discard: true })
        // A subscriber that reads nothing never grows the bridge: the next thing it is told is that it lagged.
        const next = (yield* pull)[0]
        assert.strictEqual(next?._tag, 'Resync')
        if (next?._tag === 'Resync') assert.strictEqual(next.reason, 'lag')
        // After shedding, the bridge carries on from the live edge rather than replaying the backlog it dropped.
        yield* PubSub.publish(changes, { _tag: 'Changed' as const })
        const resumed = yield* pull
        assert.strictEqual(resumed[0]?._tag, 'Changed')
        assert.isAtMost(resumed.length, 3)
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // one installation and one subscriber that stops reading
  )

  it.live(
    'opens no source before the first watch and releases it when the subscriber stops',
    () =>
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<{ readonly _tag: 'Changed' }>()
        const opened = yield* Ref.make(0)
        const closed = yield* Deferred.make<void>()
        const a = yield* startSourced({
          sources: [
            pubSubSource({
              topic: 'pool',
              resourceKind: 'pool',
              changes,
              onOpen: Ref.update(opened, count => count + 1),
              onClose: Effect.andThen(
                Ref.update(opened, count => count - 1),
                Deferred.succeed(closed, void 0),
              ),
            }),
          ],
        })
        const resource = ResourceIds.of({ owner: a.did, kind: 'pool', id: 'pool-3' })
        yield* announce(a, resource)

        // Nothing is subscribed until someone watches.
        assert.strictEqual(yield* Ref.get(opened), 0)
        const head = yield* Stream.runHead(localWatch(a, resource, ['pool']))
        assert.strictEqual(head._tag, 'Some')
        // The subscriber stopped after one element, so its source is released rather than left running.
        yield* Deferred.await(closed)
        assert.strictEqual(yield* Ref.get(opened), 0)
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // one installation, one watch that ends early
  )

  it.live(
    'refuses an unknown, repeated or unbound topic before opening a source',
    () =>
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<{ readonly _tag: 'Changed' }>()
        const opened = yield* Ref.make(0)
        const a = yield* startSourced({
          sources: [pubSubSource({ topic: 'pool', resourceKind: 'pool', changes, onOpen: Ref.update(opened, count => count + 1) })],
        })
        const resource = ResourceIds.of({ owner: a.did, kind: 'pool', id: 'pool-4' })
        yield* announce(a, resource)

        const selectors: ReadonlyArray<readonly [string, ...Array<string>]> = [['absent'], ['pool', 'pool'], ['thread']]
        for (const topics of selectors) {
          const refused = yield* Effect.result(Stream.runHead(localWatch(a, resource, topics)))
          assert.strictEqual(refused._tag, 'Failure')
          if (refused._tag === 'Failure') assert.strictEqual(refused.failure._tag, 'SharedEventRefused')
        }
        assert.strictEqual(yield* Ref.get(opened), 0)
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // one installation and three selectors that never reach a source
  )

  it.live('fails setup when two sources claim one topic', () => {
    const source = (resourceKind: string): SharedEventSource => ({ topic: 'pool', resourceKind, open: () => Stream.empty })
    const setup = SharedEvents.contributions().pipe(Effect.provideService(SharedEventSources, [source('pool'), source('worker')]))
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(setup)
      assert.strictEqual(exit._tag, 'Failure')
      if (exit._tag === 'Failure') {
        const failure = Cause.findErrorOption(exit.cause)
        assert.strictEqual(failure._tag, 'Some')
        if (failure._tag === 'Some') assert.instanceOf(failure.value, SharedSourceConflict)
      }
    })
  })

  it('rejects a selector with more than eight topics', () => {
    const resource = ResourceIds.of({ owner: 'did:key:z6MkexxJ9pCkLnJYVWMrZ4WMPUqJ11Z4tRBmmZq3brqTHQyn', thread: 't1' })
    const tooMany = Schema.decodeUnknownOption(SharedSelector)({
      resource,
      topics: Array.from({ length: 9 }, (_, index) => `t${index}`),
    })
    assert.isTrue(tooMany._tag === 'None')
    assert.isTrue(Schema.decodeUnknownOption(SharedSelector)({ resource, topics: ['thread'] })._tag === 'Some')
  })
})
