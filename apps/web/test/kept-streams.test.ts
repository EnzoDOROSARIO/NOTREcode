import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, PubSub, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { directStreams, makeKeptStreams } from '../src/web/kept-streams.ts'

/**
 * A hot source without replay, like `agent.events`: what is published while nobody is subscribed is gone. `ready`
 * resolves once a subscription is listening, so the test publishes only to a listener (no sleeps).
 */
const hotSource = (pubsub: PubSub.PubSub<number>, ready: Deferred.Deferred<void>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* Deferred.succeed(ready, undefined)

      return Stream.fromSubscription(subscription)
    }),
  )

/** A Subscription that restarts between two reads: the first reader stops after two items, the second starts later. */
const restartAcross = (options: {
  readonly read: (ready: Deferred.Deferred<void>) => Stream.Stream<number>
  readonly pubsub: PubSub.PubSub<number>
  /** A plain restart subscribes again, so the test waits for it; a kept stream never left the source. */
  readonly resubscribes: boolean
}) =>
  Effect.gen(function* () {
    const firstReady = yield* Deferred.make<void>()
    const { read, pubsub } = options
    const first = yield* read(firstReady).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
    yield* Deferred.await(firstReady)
    yield* PubSub.publishAll(pubsub, [1, 2])
    const before = yield* Fiber.join(first)
    // The gap: the old reader is gone, the new one has not started. A live preview's chunks land here.
    yield* PubSub.publishAll(pubsub, [3, 4])
    const secondReady = yield* Deferred.make<void>()
    const second = yield* read(secondReady).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
    if (options.resubscribes) yield* Deferred.await(secondReady)
    yield* PubSub.publishAll(pubsub, [5, 6])

    return [...before, ...(yield* Fiber.join(second))]
  })

describe('kept streams', () => {
  it.effect('a plain restart loses what the source sent in the gap', () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<number>()
      const seen = yield* restartAcross({ read: ready => hotSource(pubsub, ready), pubsub, resubscribes: true })
      assert.deepStrictEqual(seen, [1, 2, 5, 6])
    }),
  )

  it.effect('a kept stream reattaches and reads on: nothing lost, nothing twice', () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<number>()
      const kept = makeKeptStreams<number>({ grace: '5 seconds' })
      // Only the first read starts the source; the second reattaches to it and never subscribes again.
      const seen = yield* restartAcross({ read: ready => kept.stream('thread-a', hotSource(pubsub, ready)), pubsub, resubscribes: false })
      assert.deepStrictEqual(seen, [1, 2, 3, 4])
      assert.strictEqual(kept.size(), 1)
    }),
  )

  it.effect('a key nobody reads for the grace period stops', () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<number>()
      const kept = makeKeptStreams<number>({ grace: '5 seconds' })
      const ready = yield* Deferred.make<void>()
      const reader = yield* kept.stream('thread-a', hotSource(pubsub, ready)).pipe(Stream.take(1), Stream.runCollect, Effect.forkChild)
      yield* Deferred.await(ready)
      yield* PubSub.publish(pubsub, 1)
      yield* Fiber.join(reader)
      assert.strictEqual(kept.size(), 1, 'kept through the grace period')
      yield* TestClock.adjust('5 seconds')
      assert.strictEqual(kept.size(), 0, 'stopped once nobody came back')
    }),
  )

  it.effect('a source that ended starts again on the next read', () =>
    Effect.gen(function* () {
      const kept = makeKeptStreams<number>({ grace: '5 seconds' })
      let starts = 0
      const source = Stream.suspend(() => {
        starts += 1
        return Stream.make(starts)
      })
      assert.deepStrictEqual(yield* Stream.runCollect(kept.stream('thread-a', source)), [1])
      assert.deepStrictEqual(yield* Stream.runCollect(kept.stream('thread-a', source)), [2])
    }),
  )
})

describe('a playback does not keep streams', () => {
  it.effect('a recording reads the source itself: nothing is forked, and a second read starts the source again', () =>
    Effect.gen(function* () {
      let starts = 0
      const source = Stream.suspend(() => {
        starts += 1
        return Stream.make(starts)
      })
      // The kept book would reattach and hand back nothing; a recording has no gap to bridge, so it reads on.
      assert.deepStrictEqual(yield* Stream.runCollect(directStreams.stream('thread-a', source)), [1])
      assert.deepStrictEqual(yield* Stream.runCollect(directStreams.stream('thread-a', source)), [2])
      assert.strictEqual(directStreams.size(), 0)
    }),
  )
})
