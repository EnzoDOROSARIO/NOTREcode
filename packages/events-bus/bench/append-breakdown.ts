import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
// The Schema JIT the shipped CLI enables first thing (`apps/cli/src/start.ts`), so the encode and decode layers measured
// here are the ones `notre` and `notre serve` pay. Without it the same decode costs 21 µs more per event on this machine.
import 'effect/schema/SchemaJITCompiler/enable'
import { Clock, Console, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { EventBuses, EventTopic, sqliteTransport } from '../src/index.ts'

/**
 * Where one published event's time goes on the SQLite backend, layer by layer, so a change can name the layer it
 * fixed instead of the whole path: the bare `INSERT … RETURNING`, the same with the row decoded by a Schema, the same
 * plus the `Clock` read, the transport's `append`, and a whole `publish` through the bus (encode, append, ingest into
 * the topic log). The read side is measured too: one subscriber pull after 100 published events, the way a terminal
 * drains a turn. Every layer runs on the same file in the same process, warmed up first.
 *
 *   node packages/events-bus/bench/append-breakdown.ts [events=5000] [--json]
 *
 * A bench, not a test: it prints numbers and never asserts on time. Pin it on a shared machine (`taskset -c 0-3`).
 */

const args: ReadonlyArray<string> = process.argv.slice(2)
const events = Number(args.find(argument => /^\d+$/u.test(argument)) ?? 5_000)
const json = args.includes('--json')
const warmup = 500
const payload = '{"text":"a streamed chunk of text"}'

const Row = Schema.Struct({ offset: Schema.Number })
const decodeOne = Schema.decodeUnknownEffect(Schema.Array(Row))
const topic = EventTopic.make({ name: 'bench.append', schema: Schema.Struct({ text: Schema.String }) })
const value = { text: 'a streamed chunk of text' }

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
}

const average = (values: ReadonlyArray<number>) => values.reduce((total, sample) => total + sample, 0) / values.length

/** One layer, warmed up and then timed over every event; the median is there because the mean carries outliers. */
const layer = (name: string, perEvent: Effect.Effect<void, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < warmup; index++) yield* perEvent
    const samples: Array<number> = []
    for (let index = 0; index < events; index++) {
      const started = performance.now()
      yield* perEvent
      samples.push((performance.now() - started) * 1_000)
    }

    return { name, microsPerEvent: Math.round(average(samples)), medianMicros: Math.round(median(samples)) }
  })

const run = Effect.gen(function* () {
  const client = yield* SqlClient.SqlClient
  yield* client`CREATE TABLE bench_events (offset INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, payload TEXT NOT NULL, at INTEGER NOT NULL)`
  const insert = () => client`INSERT INTO bench_events (topic, payload, at) VALUES ('bench.append', ${payload}, 1) RETURNING offset`
  const transport = yield* sqliteTransport({ notification: 'poll' })
  const bus = yield* EventBuses.overTransport({ transport })

  const rows = yield* Effect.all(
    [
      layer('INSERT … RETURNING', Effect.asVoid(insert())),
      layer('INSERT … RETURNING, decoded', insert().pipe(Effect.flatMap(decodeOne), Effect.asVoid)),
      layer(
        'INSERT … RETURNING, decoded, Clock',
        Effect.flatMap(Clock.currentTimeMillis, () => insert().pipe(Effect.flatMap(decodeOne), Effect.asVoid)),
      ),
      layer('transport.append', Effect.asVoid(transport.append([{ topic: topic.name, payload }]))),
      layer('bus.publish (encode + append + ingest)', Effect.asVoid(bus.publish(topic, value))),
    ],
    { concurrency: 1 },
  )

  const received = yield* bus.subscribe(topic)
  const pull = yield* Stream.toPull(received)
  yield* Effect.forEach(
    Array.from({ length: warmup }, () => bus.publish(topic, value)),
    Effect.asVoid,
    { discard: true },
  )
  const pulls: Array<number> = []
  for (let index = 0; index < 200; index++) {
    yield* Effect.forEach(
      Array.from({ length: 100 }, () => bus.publish(topic, value)),
      Effect.asVoid,
      { discard: true },
    )
    const started = performance.now()
    yield* pull
    pulls.push((performance.now() - started) * 1_000)
  }
  const read = { name: 'one pull of 100 events', microsPerEvent: Math.round(average(pulls) / 100), medianMicros: Math.round(median(pulls)) }
  const result = [...rows, read]
  if (json) yield* Console.log(JSON.stringify({ events, layers: result }))
  else yield* Console.table(result.map(row => ({ layer: row.name, 'µs/event': row.microsPerEvent, 'median µs': row.medianMicros })))
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-events-bus-breakdown-' })
  yield* run.pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'bus.db') })))
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
