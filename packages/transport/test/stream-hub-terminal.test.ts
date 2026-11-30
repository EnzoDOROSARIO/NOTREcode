import { assert, describe, it } from '@effect/vitest'
import { OperationFailed, type WireError } from '@maocode/kernel'
import { Cause, Deferred, Effect, Exit, Fiber, Option, Queue, Ref, Stream } from 'effect'
import { makeStreamHub, type SharedElement, StreamConsumerLagged } from '../src/stream-hub.ts'

/** One encoded element as the hub fans it out: the output, the resume cursor it carries and that output as JSON. */
const element = (output: number): SharedElement => ({ output, cursor: String(output), encoded: JSON.stringify(output) })

const broke = (): WireError => new OperationFailed({ operationId: 'test.watch', error: { message: 'the feed broke' }, hint: 'Subscribe again.' })

/**
 * One upstream run per subscription: the hub reads `source` once per run, and the test pushes to, ends or fails the
 * queue of the run it took, so every step follows real progress instead of a sleep. `closed` says how each run ended:
 * the hub must interrupt a run it abandons, and let one whose queue ended finish on its own.
 */
const upstream = Effect.gen(function* () {
  const runs = yield* Ref.make(0)
  const opened = yield* Queue.unbounded<Queue.Queue<SharedElement, WireError | Cause.Done>>()
  const closed = yield* Queue.unbounded<'ended' | 'failed' | 'interrupted'>()
  const source = Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<SharedElement, WireError | Cause.Done>()
      yield* Ref.update(runs, count => count + 1)
      yield* Queue.offer(opened, queue)
      return Stream.fromQueue(queue).pipe(
        Stream.onExit(exit => Queue.offer(closed, Exit.isFailure(exit) ? (Cause.hasInterruptsOnly(exit.cause) ? 'interrupted' : 'failed') : 'ended')),
      )
    }),
  )
  return { runs, opened, closed, source }
})

/** Lets the fibers of the hub run until `probe` holds: a bounded spin on real progress, never a fixed wait. */
const settleUntil = (probe: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 1_000; turn += 1) {
      if (yield* probe) return true
      yield* Effect.yieldNow
    }
    return false
  })

/** The next element a consumer received, or none within the bound: an assertion failure instead of a hung take. */
const next = <A>(queue: Queue.Queue<A>): Effect.Effect<Option.Option<A>> =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 1_000; turn += 1) {
      if ((yield* Queue.size(queue)) > 0) return Option.some(yield* Queue.take(queue))
      yield* Effect.yieldNow
    }
    return Option.none<A>()
  })

describe('a shared source that ended', () => {
  it.effect('a watcher attaching after the end reads a new run, and the old watcher leaving does not remove it', () =>
    Effect.gen(function* () {
      const hub = yield* makeStreamHub()
      const feed = yield* upstream
      const watch = Effect.gen(function* () {
        const delivered = yield* Ref.make<string | undefined>(undefined)
        return hub.subscribe({ key: 'feed', operationId: 'test.watch', source: feed.source, delivered })
      })

      // A stays subscribed across the end of the source: its handler holds on the gate, so A is still attached.
      const gate = yield* Deferred.make<void>()
      const aSaw = yield* Deferred.make<number>()
      const aDone = yield* Deferred.make<void>()
      yield* Effect.forkScoped(
        (yield* watch).pipe(
          Stream.runForEach(value => Deferred.succeed(aSaw, Number(value.output)).pipe(Effect.andThen(Deferred.await(gate)))),
          Effect.ensuring(Deferred.succeed(aDone, undefined)),
        ),
      )
      const first = yield* Queue.take(feed.opened)
      yield* Queue.offer(first, element(1))
      yield* Deferred.await(aSaw)

      // B shares A's run, reads the End of the shared source and leaves.
      const bSaw = yield* Deferred.make<number>()
      const bDone = yield* Deferred.make<void>()
      yield* Effect.forkScoped(
        (yield* watch).pipe(
          Stream.runForEach(value => Deferred.succeed(bSaw, Number(value.output))),
          Effect.ensuring(Deferred.succeed(bDone, undefined)),
        ),
      )
      yield* Queue.offer(first, element(2))
      yield* Deferred.await(bSaw)
      assert.strictEqual(yield* Ref.get(feed.runs), 1, 'B joined the run A is reading')
      yield* Queue.end(first)
      yield* Deferred.await(bDone)

      // C attaches to the same key after the end: the ended run must not swallow it.
      const cSaw = yield* Queue.unbounded<number>()
      yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(cSaw, Number(value.output)))))
      assert.isTrue(yield* settleUntil(Effect.map(Ref.get(feed.runs), count => count > 1)), 'a watcher attaching after the end starts a new run of the source')
      const second = yield* Queue.take(feed.opened)
      yield* Queue.offer(second, element(3))
      assert.strictEqual(yield* Queue.take(cSaw), 3, 'C reads the element of the new run')

      // A leaving is the last detach of the ended run: it must not take the replacement entry for that key with it.
      yield* Deferred.succeed(gate, undefined)
      yield* Deferred.await(aDone)
      const dSaw = yield* Deferred.make<number>()
      yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Deferred.succeed(dSaw, Number(value.output)))))
      let offered = 3
      while (!(yield* Deferred.isDone(dSaw))) {
        if (offered > 200) return yield* Effect.die('the watcher attaching after the old one left never received an element')
        offered += 1
        yield* Queue.offer(second, element(offered))
        yield* Effect.yieldNow
      }
      assert.strictEqual(yield* Ref.get(feed.runs), 2, 'the watcher attaching after the old one left shares the replacement run instead of opening another')
      const expected = Array.from({ length: offered - 3 }, (_, index) => index + 4)
      assert.isTrue(yield* settleUntil(Effect.map(Queue.size(cSaw), size => size === expected.length)), 'C received every later element')
      assert.deepStrictEqual(Array.from(yield* Queue.takeAll(cSaw)), expected, 'C kept reading the replacement run after the old watcher left')
    }),
  )

  it.effect('a shared source that failed is replaced too, and the failure reaches the watcher on it', () =>
    Effect.gen(function* () {
      const hub = yield* makeStreamHub()
      const feed = yield* upstream
      const watch = Effect.gen(function* () {
        const delivered = yield* Ref.make<string | undefined>(undefined)
        return hub.subscribe({ key: 'feed', operationId: 'test.watch', source: feed.source, delivered })
      })

      // A stays subscribed across the failure of the source, like the consumer of a socket that has not drained yet.
      const gate = yield* Deferred.make<void>()
      const aSaw = yield* Deferred.make<number>()
      yield* Effect.forkScoped(
        (yield* watch).pipe(Stream.runForEach(value => Deferred.succeed(aSaw, Number(value.output)).pipe(Effect.andThen(Deferred.await(gate))))),
      )
      const first = yield* Queue.take(feed.opened)
      yield* Queue.offer(first, element(1))
      yield* Deferred.await(aSaw)

      const bSaw = yield* Deferred.make<number>()
      const bExit = yield* Deferred.make<Exit.Exit<void, WireError | StreamConsumerLagged>>()
      yield* Effect.forkScoped(
        (yield* watch).pipe(
          Stream.runForEach(value => Deferred.succeed(bSaw, Number(value.output))),
          Effect.exit,
          Effect.flatMap(exit => Deferred.succeed(bExit, exit)),
        ),
      )
      yield* Queue.offer(first, element(2))
      yield* Deferred.await(bSaw)
      yield* Queue.fail(first, broke())
      const reached = yield* Deferred.await(bExit)
      assert.isTrue(Exit.isFailure(reached), 'the failure of the shared source reached the watcher on it')
      const reachedTag = Exit.isFailure(reached)
        ? Option.map(Exit.findErrorOption(reached), error => error._tag).pipe(Option.getOrElse(() => 'no wire error'))
        : 'success'
      assert.strictEqual(reachedTag, 'OperationFailed', 'the watcher received the wire error of the shared source')

      const cSaw = yield* Queue.unbounded<number>()
      yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(cSaw, Number(value.output)))))
      assert.isTrue(
        yield* settleUntil(Effect.map(Ref.get(feed.runs), count => count > 1)),
        'a watcher attaching after the failure starts a new run instead of joining the failed one',
      )
      const second = yield* Queue.take(feed.opened)
      yield* Queue.offer(second, element(3))
      assert.strictEqual(yield* Queue.take(cSaw), 3, 'the new run delivers to the watcher that attached after the failure')
      yield* Deferred.succeed(gate, undefined)
    }),
  )

  it.effect('a live key still shares one run, and the run the hub abandons is interrupted', () =>
    Effect.gen(function* () {
      const hub = yield* makeStreamHub()
      const feed = yield* upstream
      const watch = Effect.gen(function* () {
        const delivered = yield* Ref.make<string | undefined>(undefined)
        return hub.subscribe({ key: 'feed', operationId: 'test.watch', source: feed.source, delivered })
      })

      // A run whose queue ends finishes on its own: the hub does not interrupt what already stopped.
      const saw = yield* Queue.unbounded<number>()
      const firstLife = yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(saw, Number(value.output)))))
      const first = yield* Queue.take(feed.opened)
      yield* Queue.offer(first, element(1))
      assert.deepStrictEqual(Option.getOrNull(yield* next(saw)), 1, 'the only watcher of a fresh key reads the element')
      yield* Queue.end(first)
      yield* Fiber.await(firstLife)
      assert.strictEqual(yield* Queue.take(feed.closed), 'ended', 'the run whose queue ended is not interrupted')

      // Two watchers on the same live key share one run: the retirement of an ended entry did not cost sharing.
      const secondSaw = yield* Queue.unbounded<number>()
      const thirdSaw = yield* Queue.unbounded<number>()
      const second = yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(secondSaw, Number(value.output)))))
      const third = yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(thirdSaw, Number(value.output)))))
      const live = yield* Queue.take(feed.opened)
      yield* Queue.offer(live, element(2))
      assert.deepStrictEqual(Option.getOrNull(yield* next(secondSaw)), 2, 'the first watcher of the live key reads the element')
      assert.deepStrictEqual(Option.getOrNull(yield* next(thirdSaw)), 2, 'the second watcher of the live key reads the same element')
      assert.strictEqual(yield* Ref.get(feed.runs), 2, 'the two watchers of a live key share one run')

      // Both leave without ending the source: the hub interrupts the run nobody reads any more.
      yield* Fiber.interrupt(second)
      yield* Fiber.interrupt(third)
      assert.strictEqual(yield* Queue.take(feed.closed), 'interrupted', 'the abandoned run is interrupted, not left reading')

      // A watcher arriving after that reads a run of its own.
      const fourthSaw = yield* Queue.unbounded<number>()
      yield* Effect.forkScoped((yield* watch).pipe(Stream.runForEach(value => Queue.offer(fourthSaw, Number(value.output)))))
      assert.isTrue(yield* settleUntil(Effect.map(Ref.get(feed.runs), count => count === 3)), 'a watcher attaching after the abandoned run starts a third run')
      const arrived = yield* Queue.take(feed.opened)
      yield* Queue.offer(arrived, element(3))
      assert.deepStrictEqual(Option.getOrNull(yield* next(fourthSaw)), 3, 'the new run delivers to the watcher that attached after it')
    }),
  )
})
