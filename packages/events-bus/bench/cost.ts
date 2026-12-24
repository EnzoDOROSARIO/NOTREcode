import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { type BusTransport, EventBuses, EventTopic, sqliteTransport } from '../src/index.ts'
import type { SqliteTransportOptions } from '../src/sqlite.ts'

/**
 * What the SQLite bus costs to keep running: reads and CPU of one idle follower (the process `notre serve` keeps), the
 * bytes one event adds, and how long another process's event takes to reach a subscriber. Each window has exactly one
 * follower on its own database file, so nothing else is spending CPU.
 *
 * Run: `node packages/events-bus/bench/cost.ts`.
 */

const Delta = Schema.Struct({ runId: Schema.String, sentAt: Schema.Number, text: Schema.String })
const deltas = EventTopic.make({ name: 'bench.deltas', schema: Delta })
const sampleText = 'a streamed chunk of text'
const message = JSON.stringify({
  id: 'm-1',
  thread: 't-1',
  seq: 1,
  parts: [{ _tag: 'Text', text: sampleText }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: 'corr-1',
  at: 1_763_000_000_000,
})
const thread = JSON.stringify({ id: 't-1', title: 'Fix login', updatedAt: 1_763_000_000_000 })
const deltaPayload = JSON.stringify({ runId: 'run-1', sentAt: 1_763_000_000_000, text: sampleText })

interface Counters {
  reads: number
  readMicros: number
  waits: number
}

const counted = (transport: BusTransport, counters: Counters): BusTransport => ({
  ...transport,
  readAfter: (offset, limit) =>
    Effect.suspend(() => {
      const started = performance.now()
      counters.reads += 1
      return Effect.tap(transport.readAfter(offset, limit), () =>
        Effect.sync(() => {
          counters.readMicros += performance.now() - started
        }),
      )
    }),
  wait: after =>
    Effect.suspend(() => {
      counters.waits += 1
      return transport.wait(after)
    }),
})

const zero = (): Counters => ({ reads: 0, readMicros: 0, waits: 0 })

const percentiles = (samples: ReadonlyArray<number>) => {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (fraction: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? 0)
  return { p50: at(0.5), p95: at(0.95), max: at(1) }
}

const temporaryBusFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-events-bus-cost-' }), 'bus.db')
})

/** One connection to `filename`, its counted transport, and a bus whose follower waits on it. */
const open = (filename: string, options: SqliteTransportOptions = {}) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(SqlitePlatform.node({ filename }))
    const seen = zero()
    const transport = counted(yield* sqliteTransport(options).pipe(Effect.provideContext(context)), seen)
    const bus = yield* EventBuses.overTransport({ transport })
    const sql = yield* Effect.service(SqlClient.SqlClient).pipe(Effect.provideContext(context))

    return { sql, transport, bus, seen }
  })

const seed = (sql: SqlClient.SqlClient, rows: number) =>
  sql`WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter WHERE n < ${rows})
    INSERT INTO bus_events (topic, payload, at)
    SELECT 'bench.deltas', '{"runId":"seed","sentAt":0,"text":"' || substr(hex(zeroblob(100)), 1, 200) || '"}', 0 FROM counter`

/** Reads, waits and CPU of one follower while nobody publishes. */
const idleWindow = Effect.fn('idle')(function* (label: string, options: SqliteTransportOptions, rows: number) {
  const opened = yield* Effect.scoped(
    Effect.gen(function* () {
      const bus = yield* open(yield* temporaryBusFile, options)
      if (rows > 0) yield* seed(bus.sql, rows)
      // Let the follower settle: its first read, then its wait.
      yield* Effect.sleep(500)
      const before = { ...bus.seen }
      const cpuBefore = process.cpuUsage()
      yield* Effect.sleep(2_000)

      const cpu = process.cpuUsage(cpuBefore)
      return {
        label,
        seen: { reads: bus.seen.reads - before.reads, readMicros: bus.seen.readMicros - before.readMicros, waits: bus.seen.waits - before.waits },
        cpu,
      }
    }),
  )

  return {
    label,
    'reads/s': Math.round((opened.seen.reads / 2) * 10) / 10,
    'waits/s': Math.round((opened.seen.waits / 2) * 10) / 10,
    'read µs/read': opened.seen.reads === 0 ? 0 : Math.round((opened.seen.readMicros * 1_000) / opened.seen.reads),
    'cpu µs/s': Math.round((opened.cpu.user + opened.cpu.system) / 2),
  }
})

/** Append-to-subscriber latency across two connections on one file, the writer publishing 500 events a second. */
const latency = Effect.fn('latency')(function* (label: string, options: SqliteTransportOptions) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const filename = yield* temporaryBusFile
      const writer = yield* open(filename, options)
      const reader = yield* open(filename, options)
      const latencies: Array<number> = []
      const pull = yield* Stream.toPull(yield* reader.bus.subscribe(deltas))
      const drain = Effect.gen(function* () {
        while (latencies.length < 200) {
          for (const delivery of yield* pull) if (delivery._tag === 'Event') latencies.push(performance.now() - delivery.value.sentAt)
        }
      }).pipe(Effect.timeoutOption('20 seconds'))
      const write = Effect.gen(function* () {
        for (let index = 0; index < 200; index++) {
          yield* writer.bus.publish(deltas, { runId: 'r1', sentAt: performance.now(), text: sampleText })
          yield* Effect.sleep(2)
        }
      })
      yield* Effect.all([write, drain], { concurrency: 'unbounded' })

      return { label, samples: latencies.length, ...percentiles(latencies) }
    }),
  )
})

const bytes = Effect.fn('bytes')(function* () {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const bus = yield* open(yield* temporaryBusFile)
      const before = yield* bus.sql<{ readonly n: number; readonly b: number }>`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)), 0) AS b FROM bus_events`
      // One message send as plugins/threads publishes it (the message, then the thread it belongs to), then one delta.
      yield* bus.transport.append([{ topic: 'threads.messages', payload: message }])
      yield* bus.transport.append([{ topic: 'threads.threads', payload: thread }])
      yield* bus.transport.append([{ topic: 'bench.deltas', payload: deltaPayload }])
      const after = yield* bus.sql<{ readonly n: number; readonly b: number }>`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)), 0) AS b FROM bus_events`

      const rows = (after[0]?.n ?? 0) - (before[0]?.n ?? 0)
      const written = (after[0]?.b ?? 0) - (before[0]?.b ?? 0)
      return {
        rowsWritten: rows,
        bytesWritten: written,
        bytesPerRow: Math.round(written / rows),
        rowsPerMessageSend: 2,
        bytesPerMessageSend: message.length + thread.length,
        deltaPayload: deltaPayload.length,
        textBytes: sampleText.length,
        deltaOverhead: `${(deltaPayload.length / sampleText.length).toFixed(1)}x`,
        messageOverhead: `${(message.length / sampleText.length).toFixed(1)}x`,
      }
    }),
  )
})

const program = Effect.gen(function* () {
  const idle = [
    yield* idleWindow('probe (default), empty table', {}, 0),
    yield* idleWindow('probe (default), 10 000 rows', {}, 10_000),
    yield* idleWindow('poll 100 ms (the path before this change), 10 000 rows', { notification: 'poll', pollIntervalMs: 100 }, 10_000),
  ]
  const latencies = [
    yield* latency('probe (default)', {}),
    yield* latency('poll 100 ms (the path before this change)', { notification: 'poll', pollIntervalMs: 100 }),
  ]

  return { idle, latencyMs: latencies, bytes: yield* bytes() }
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

console.log(JSON.stringify(await Effect.runPromise(program), null, 2))
