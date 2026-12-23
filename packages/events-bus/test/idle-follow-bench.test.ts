import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { BusWatch, type Watch } from '../bench/idle-follow.ts'
import { EventTopic } from '../src/index.ts'

/**
 * The counter harness `verification/bench/idle-follow.ts` measures with, proven before its numbers are believed: it names a
 * newest-offset lookup apart from a full event read, it catches the same rows read twice, and it catches an observed
 * marker count that does not match what was committed. Then the workload those counters describe: a quiet follower
 * reads no row, and every marker another connection commits reaches the watcher once and in order.
 *
 * The counter checks run on `TestClock`, so ten quiet seconds are ten simulated ones and the numbers are exact; the
 * workload that needs a second connection to write while this one waits is `live`.
 */

const Marker = Schema.Struct({ n: Schema.Number })
const markers = EventTopic.make({ name: 'test.markers', schema: Marker })

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'bus.db')
}).pipe(Effect.provide(NodeServices.layer))

/** `rows` markers appended the way another process's publish reaches the table: one committed `INSERT` each. */
const append = (watch: Watch, rows: number) =>
  Effect.forEach(
    Array.from({ length: rows }, (_, index) => index + 1),
    n => watch.transport.append([{ topic: markers.name, payload: JSON.stringify({ n }) }]),
    { discard: true },
  )

const marker = (n: number) => ({ topic: markers.name, payload: JSON.stringify({ n }) })

describe('events-bus idle follow bench', () => {
  it.effect('the counter names a newest-offset lookup, a full event read and an append from the statement each runs', () =>
    Effect.sync(() => {
      // The statements `sqliteTransport` compiles, as the bench reads them.
      assert.strictEqual(BusWatch.statementKind('SELECT MAX(offset) AS head FROM bus_events'), 'probe')
      assert.strictEqual(BusWatch.statementKind("SELECT seq AS head FROM sqlite_sequence WHERE name = 'bus_events'"), 'probe')
      assert.strictEqual(BusWatch.statementKind('SELECT offset, topic, payload FROM bus_events WHERE offset > ? ORDER BY offset LIMIT ?'), 'read')
      assert.strictEqual(BusWatch.statementKind('INSERT INTO bus_events (topic, payload, at) VALUES (?, ?, ?) RETURNING offset'), 'append')
      assert.strictEqual(BusWatch.statementKind('DELETE FROM bus_events WHERE offset <= ? RETURNING offset'), 'prune')
      assert.strictEqual(BusWatch.statementKind('CREATE TABLE bus_events (offset INTEGER PRIMARY KEY AUTOINCREMENT)'), 'schema')
    }),
  )

  it.effect('a quiet follower looks for the newest offset and never reads the table', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const moved = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const bus = yield* BusWatch.open(yield* temporaryFile, {}, counters)
          yield* Effect.yieldNow
          const before = { probes: BusWatch.probes(bus.watch), reads: counters.read, rowsRead: bus.watch.rowsRead }
          // Ten quiet seconds: the follower's first read saw an empty table, and it has been parked in its wait since.
          yield* TestClock.adjust(10_000)
          yield* Effect.yieldNow

          return { probes: BusWatch.probes(bus.watch) - before.probes, reads: counters.read - before.reads, rowsRead: bus.watch.rowsRead - before.rowsRead }
        }),
      )
      // The probe loop backs off from 25 ms to 500 ms, so ten quiet seconds are a handful of lookups and no read.
      assert.isAtLeast(moved.probes, 10)
      assert.strictEqual(moved.reads, 0)
      assert.strictEqual(moved.rowsRead, 0)
    }).pipe(Effect.scoped),
  )

  it.effect('a longer quiet spell adds probes, never a full read', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const windows = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const bus = yield* BusWatch.open(yield* temporaryFile, {}, counters)
          yield* Effect.yieldNow
          const first = { probes: BusWatch.probes(bus.watch), reads: counters.read }
          yield* TestClock.adjust(10_000)
          yield* Effect.yieldNow
          const second = { probes: BusWatch.probes(bus.watch), reads: counters.read }
          yield* TestClock.adjust(40_000)
          yield* Effect.yieldNow

          return {
            probes: [second.probes - first.probes, BusWatch.probes(bus.watch) - second.probes],
            reads: [second.reads - first.reads, counters.read - second.reads],
          }
        }),
      )
      assert.isAbove(windows.probes[1] ?? 0, windows.probes[0] ?? 0)
      assert.deepStrictEqual(windows.reads, [0, 0])
    }).pipe(Effect.scoped),
  )

  it.effect('one watch keeps the transport calls apart, so the probe loop is what the counter is left with', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const seen = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const bus = yield* BusWatch.open(yield* temporaryFile, {}, counters)
          yield* Effect.yieldNow
          yield* TestClock.adjust(1_000)
          yield* Effect.yieldNow

          return { calls: { ...bus.watch.calls }, probes: BusWatch.probes(bus.watch), sqlProbes: counters.probe }
        }),
      )
      // The `head` read at open is a `SELECT MAX(offset)` too, and the nothing-to-read read is a call with no rows.
      assert.strictEqual(seen.calls.head, 1)
      assert.strictEqual(seen.calls.read, 1)
      assert.strictEqual(seen.sqlProbes - seen.calls.head, seen.probes)
      assert.isAtLeast(seen.probes, 1)
    }).pipe(Effect.scoped),
  )

  it.effect('a subscriber replaying the table reads it in batches, once', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const replayed = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const filename = yield* temporaryFile
          const writer = yield* BusWatch.open(filename, { notification: 'poll', pollIntervalMs: 100 })
          yield* append(writer.watch, 600)
          // Opened after the rows were committed, so the follower starts at the head and only the replay reads them.
          const reader = yield* BusWatch.open(filename, {}, counters)
          const before = { rowsRead: reader.watch.rowsRead }
          const subscription = yield* reader.bus.subscribe(markers, { after: 0 })
          const observed = yield* Stream.runCollect(Stream.take(subscription, 600))

          return {
            batches: reader.watch.windows.filter(window => window.offsets.length > 0).length,
            rowsRead: reader.watch.rowsRead - before.rowsRead,
            observed: observed.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : Number.NaN)),
            problems: BusWatch.duplicatedReads(reader.watch),
          }
        }),
      )
      // 600 records at the 256-record batch: three reads carrying rows, and no row read twice.
      assert.strictEqual(replayed.batches, 3)
      assert.strictEqual(replayed.rowsRead, 600)
      assert.deepStrictEqual(replayed.problems, [])
      assert.deepStrictEqual(
        replayed.observed,
        Array.from({ length: 600 }, (_, index) => index + 1),
      )
    }).pipe(Effect.scoped),
  )

  it.live('every marker another connection commits reaches the watcher once and in order', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const settled = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const filename = yield* temporaryFile
          const writer = yield* BusWatch.open(filename)
          const reader = yield* BusWatch.open(filename, {}, counters)
          const subscription = yield* reader.bus.subscribe(markers)
          const collect = Stream.runCollect(Stream.take(subscription, 40)).pipe(
            Effect.map(deliveries => deliveries.map(delivery => (delivery._tag === 'Event' ? delivery.value.n : Number.NaN))),
          )
          const [observed] = yield* Effect.all([collect, append(writer.watch, 40)], { concurrency: 'unbounded' })

          return { observed, rowsRead: reader.watch.rowsRead, problems: BusWatch.duplicatedReads(reader.watch) }
        }),
      )
      assert.deepStrictEqual(settled.problems, [])
      assert.deepStrictEqual(
        BusWatch.compareObserved(
          settled.observed,
          Array.from({ length: 40 }, (_, index) => index + 1),
        ),
        [],
      )
      // Delivered once: the follower read every marker once and nothing else.
      assert.strictEqual(settled.rowsRead, 40)
    }).pipe(Effect.scoped),
  )

  it.effect('the harness flags the same rows read twice and an observed count that does not match', () =>
    Effect.gen(function* () {
      const counters = BusWatch.emptyCounters()
      const flagged = yield* BusWatch.counted(
        counters,
        Effect.gen(function* () {
          const filename = yield* temporaryFile
          const writer = yield* BusWatch.open(filename)
          yield* writer.watch.transport.append([marker(1)])
          const reader = yield* BusWatch.open(filename, {}, counters)
          // The duplication a second `readAfter` from the same offset makes: that record would be ingested twice.
          yield* reader.watch.transport.readAfter(0, 256)
          yield* reader.watch.transport.readAfter(0, 256)

          return {
            duplicates: BusWatch.duplicatedReads(reader.watch),
            short: BusWatch.compareObserved([1, 2], [1, 2, 3]),
            repeated: BusWatch.compareObserved([1, 2, 2], [1, 2, 3]),
            reordered: BusWatch.compareObserved([2, 1], [1, 2]),
          }
        }),
      )
      assert.strictEqual(flagged.duplicates.length, 1)
      assert.match(flagged.duplicates[0] ?? '', /duplicated read: reads after offset 0 both returned offsets 1/)
      assert.isTrue(flagged.short.some(problem => problem === 'observed 2 markers, expected 3: 1,2'))
      assert.isTrue(flagged.short.some(problem => problem === 'never observed: 3'))
      assert.isTrue(flagged.repeated.some(problem => problem === 'observed twice: 2'))
      assert.isTrue(flagged.reordered.some(problem => problem.startsWith('out of order: saw 2,1')))
      // A workload whose counter matches what it committed flags nothing, so the checks above are not always red.
      assert.deepStrictEqual(BusWatch.compareObserved([1, 2, 3], [1, 2, 3]), [])
    }).pipe(Effect.scoped),
  )
})
