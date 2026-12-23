import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { type EventBusShape, EventBuses, EventTopic, sqliteTransport } from '../src/index.ts'

/**
 * What one event costs from `publish` to a subscriber holding it: in process, over SQLite in the same process (the
 * local fast path: one `INSERT … RETURNING`), and over SQLite to another connection on the same file (the follower's
 * poll). Each event is a text delta sized like a streamed token chunk. Run: `node packages/events-bus/bench/publish.ts`.
 */
const events = 5_000
const warmup = 500

const Delta = Schema.Struct({ runId: Schema.String, text: Schema.String })
const deltas = EventTopic.make({ name: 'bench.deltas', schema: Delta })
const delta = { runId: 'run-1', text: 'a streamed chunk of text' }

const measure = (label: string, publisher: EventBusShape, subscriber: EventBusShape) =>
  Effect.gen(function* () {
    const received = yield* subscriber.subscribe(deltas)
    const pull = yield* Stream.toPull(received)
    let seen = 0
    /** Batches stay under the topic capacity, as a terminal draining a turn's deltas does, so nothing lags. */
    const publishAndReceive = (count: number) =>
      Effect.gen(function* () {
        for (let batch = 0; batch < count / 100; batch++) {
          const target = seen + 100
          for (let index = 0; index < 100; index++) yield* publisher.publish(deltas, delta)
          while (seen < target) seen += (yield* pull).length
        }
      })
    yield* publishAndReceive(warmup)
    const start = performance.now()
    yield* publishAndReceive(events)

    return { label, microsPerEvent: Math.round(((performance.now() - start) * 1e3) / events) }
  }).pipe(Effect.scoped)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-events-bus-bench-' }), 'bus.db')
  const sqliteBus = Effect.gen(function* () {
    const transport = yield* sqliteTransport({ pollIntervalMs: 5 }).pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename }))))
    return yield* EventBuses.overTransport({ transport })
  })
  const inProcess = yield* EventBuses.inProcess()
  const local = yield* sqliteBus
  const other = yield* sqliteBus
  console.table([
    yield* measure('in-process', inProcess, inProcess),
    yield* measure('sqlite, same process (fast path)', local, local),
    yield* measure('sqlite, another connection (follower, 5 ms poll)', local, other),
  ])
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
