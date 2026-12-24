// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Clock, Effect, Queue, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { branchMapChanges } from '../src/ui/branch-map.ts'

/** A page connection whose `runs.watch` sends what `events` holds; every other watch is off. */
const clientOf = (events: Queue.Dequeue<Schema.Json>) =>
  KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: () => Effect.die('nothing is read here'),
    invokeById: () => Effect.die('nothing is read here'),
    stream: operation =>
      operation.id === 'runs.watch'
        ? Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
        : Stream.never,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

describe('branchMapChanges', () => {
  it.effect('asks for one read every ten seconds while runs never stop changing', () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<Schema.Json>()
      const signals: Array<number> = []
      yield* branchMapChanges.pipe(
        Stream.runForEach(() => Effect.map(Clock.currentTimeMillis, at => signals.push(at))),
        Effect.provideService(KernelClient, clientOf(events)),
        Effect.forkScoped,
      )
      // The followed watch opens before the first change.
      yield* TestClock.adjust('1 second')
      for (let change = 0; change < 350; change++) {
        yield* Queue.offer(events, {})
        yield* TestClock.adjust('100 millis')
      }
      // Read before the changes stop: the first one takes a few steps to arrive, so the time between signals is what counts.
      assert.deepStrictEqual(
        signals.slice(1).map((at, index) => at - (signals[index] ?? 0)),
        [10_000, 10_000],
      )
    }),
  )
})
