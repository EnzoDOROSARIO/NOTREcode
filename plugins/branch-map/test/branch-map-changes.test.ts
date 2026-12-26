// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { FocusedThread } from '@notrecode/web-plugin/focused-thread'
import { Clock, Effect, PubSub, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { branchMapReads } from '../src/ui/branch-map.ts'
import scenes from '../ui/scenes.ts'

const populated = scenes.scenes.find(scene => scene.id === 'branch-map-populated')?.fixtures[0]?.reply
const map = populated?.ok === true ? populated.output : null

/** A page connection whose `runs.watch` sends what `events` holds, every other watch off; `read` is told of each map read. */
const clientOf = (events: PubSub.PubSub<Schema.Json>, read: Effect.Effect<void>) =>
  KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: operation => Effect.andThen(read, Schema.decodeUnknownEffect(operation.output)(map).pipe(Effect.orDie)),
    invokeById: () => Effect.die('nothing is read here'),
    stream: operation =>
      operation.id === 'runs.watch'
        ? Stream.fromPubSub(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
        : Stream.never,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** Moves the clock a second at a time: a signal crosses several streams, and each hop needs its own turn. */
const pass = (seconds: number) => Effect.repeat(TestClock.adjust('1 second'), { times: seconds - 1 })

/** Follows a map that opened 30 s ago: `reads` holds when it asked for a read since then, its catch-up read left out. */
const openMap = Effect.gen(function* () {
  const events = yield* PubSub.unbounded<Schema.Json>()
  const asked: Array<number> = []
  yield* branchMapReads(null).pipe(
    Stream.runDrain,
    Effect.provideService(
      KernelClient,
      clientOf(
        events,
        Effect.map(Clock.currentTimeMillis, now => {
          asked.push(now)
        }),
      ),
    ),
    Effect.provideService(IslandParams, IslandParams.of({})),
    Effect.provide(FocusedThread.layer),
    Effect.forkScoped,
  )
  yield* pass(30)
  const before = asked.length

  return { change: PubSub.publish(events, {}), reads: () => asked.slice(before) }
})

const showTab = (state: 'visible' | 'hidden') =>
  Effect.sync(() => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })

describe('branchMapReads', () => {
  it.effect('ten changes one second apart give two reads, ten seconds apart', () =>
    Effect.gen(function* () {
      const { change, reads } = yield* openMap
      const start = yield* Clock.currentTimeMillis
      for (let count = 0; count < 10; count++) {
        yield* change
        yield* pass(1)
      }
      yield* pass(60)
      const [first = 0, second = 0, ...more] = reads()
      assert.isBelow(first - start, 5000, 'the first read waits for nothing')
      assert.strictEqual(second - first, 10_000)
      assert.deepStrictEqual(more, [])
    }),
  )

  it.effect('a hidden browser tab reads nothing, and reads once when it is shown again', () =>
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() => showTab('visible'))
      const { change, reads } = yield* openMap
      yield* showTab('hidden')
      yield* pass(5)
      for (let count = 0; count < 10; count++) {
        yield* change
        yield* pass(5)
      }
      assert.deepStrictEqual(reads(), [])
      yield* showTab('visible')
      yield* pass(60)
      assert.strictEqual(reads().length, 1)
    }),
  )
})
