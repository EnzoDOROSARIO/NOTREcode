import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { node } from '@maocode/storage-sqlite/node'
import { Context, Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import { type Delivery, EventBus, EventBuses, EventTopic, layerSqlite, memoryTransport, sqliteTransport } from '../src/index.ts'

const Tick = Schema.Struct({ n: Schema.Number })
const ticks = EventTopic.make({ name: 'test.ticks', schema: Tick })
const other = EventTopic.make({ name: 'test.other', schema: Tick })

const values = (deliveries: ReadonlyArray<Delivery<{ readonly n: number }>>) =>
  deliveries.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : `lagged ${delivery.missedFrom}..${delivery.resumeCursor}`))

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'bus.db')
}).pipe(Effect.provide(NodeServices.layer))

describe('events-bus', () => {
  it.effect('in process: a subscriber sees what was published after it subscribed, in order, per topic', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess()
      yield* bus.publish(ticks, { n: 0 })
      const stream = yield* bus.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3], n => bus.publish(ticks, { n }))
      yield* bus.publish(other, { n: 99 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(stream, 3))), [1, 2, 3])
    }).pipe(Effect.scoped),
  )

  it.effect('a slow subscriber holds no queue: past the capacity it gets one Lagged, then the retained events', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 4 })
      const slow = yield* bus.subscribe(ticks)
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], n => bus.publish(ticks, { n }), { discard: true })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(slow, 5))), ['lagged 1..6', 7, 8, 9, 10])
    }).pipe(Effect.scoped),
  )

  it.effect('a subscriber that keeps up never lags, however many events pass through', () =>
    Effect.gen(function* () {
      const bus = yield* EventBuses.inProcess({ capacity: 2 })
      const stream = yield* bus.subscribe(ticks)
      const pull = yield* Stream.toPull(stream)
      const seen: Array<string | number> = []
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- publish one, read one is the point
      for (let n = 1; n <= 20; n++) {
        yield* bus.publish(ticks, { n })
        seen.push(...values(yield* pull))
      }
      assert.deepStrictEqual(
        seen,
        Array.from({ length: 20 }, (_, index) => index + 1),
      )
    }).pipe(Effect.scoped),
  )

  it.live('over a shared transport, two buses see each other’s events and their own, in one order', () =>
    Effect.gen(function* () {
      const shared = yield* memoryTransport()
      const left = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const right = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
      const onLeft = yield* left.subscribe(ticks)
      const onRight = yield* right.subscribe(ticks)
      yield* left.publish(ticks, { n: 1 })
      yield* right.publish(ticks, { n: 2 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onLeft, 2))), [1, 2])
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onRight, 2))), [1, 2])
    }).pipe(Effect.scoped),
  )

  it.live('sqlite: two connections to one file see each other’s events through bus_events', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile
      const busOn = (context: Context.Context<SqlClient.SqlClient>) =>
        Effect.map(Layer.build(Layer.provide(layerSqlite({ pollIntervalMs: 5 }), Layer.succeedContext(context))), built => Context.get(built, EventBus))
      const first = yield* busOn(yield* Layer.build(node({ filename })))
      const second = yield* busOn(yield* Layer.build(node({ filename })))
      assert.strictEqual(first.backend, 'sqlite')
      const onSecond = yield* second.subscribe(ticks)
      yield* first.publish(ticks, { n: 1 })
      yield* first.publish(ticks, { n: 2 })
      assert.deepStrictEqual(values(yield* Stream.runCollect(Stream.take(onSecond, 2))), [1, 2])
    }).pipe(Effect.scoped),
  )

  it.effect('sqlite retention keeps at most maxRows rows and none older than maxAgeMs', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transport = yield* sqliteTransport({ retention: { maxRows: 5, maxAgeMs: 1_000 } })
      yield* Effect.forEach(
        Array.from({ length: 20 }, (_, n) => n),
        n => transport.append({ topic: 'test.ticks', payload: JSON.stringify({ n }) }),
        {
          discard: true,
        },
      )
      assert.strictEqual(yield* transport.prune, 15)
      const kept = yield* sql<{ readonly offset: number }>`SELECT offset FROM bus_events ORDER BY offset`
      assert.deepStrictEqual(
        kept.map(row => row.offset),
        [16, 17, 18, 19, 20],
      )
      yield* TestClock.adjust(1_001)
      yield* transport.append({ topic: 'test.ticks', payload: JSON.stringify({ n: 21 }) })
      assert.strictEqual(yield* transport.prune, 5)
      assert.deepStrictEqual(yield* transport.readAfter(0, 100), [{ offset: 21, topic: 'test.ticks', payload: '{"n":21}' }])
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename }))))),
  )

  it.effect('without a provided bus, setups resolving with one key share one in-process bus', () =>
    Effect.gen(function* () {
      const key = {}
      const [a, b, c] = yield* Effect.all([EventBuses.resolve(key), EventBuses.resolve(key), EventBuses.resolve()])
      assert.strictEqual(a, b)
      assert.notStrictEqual(a, c)
      const provided = yield* EventBuses.inProcess()
      assert.strictEqual(yield* EventBuses.resolve(key).pipe(Effect.provideService(EventBus, provided)), provided)
    }),
  )
})
