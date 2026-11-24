import { type BusTransport, EventBuses, EventTopic } from '@maocode/events-bus'
import { Effect, Schema, type Scope, Stream } from 'effect'
import { expect } from './expect.ts'
import { type AdapterCase, type AdapterImplementation, runAdapterSuite } from './run.ts'

/**
 * One shared log as several processes see it: each `forBus` is the handle one process's bus holds (the memory
 * transport's `forBus`, or `sqliteTransport()` over the same database file).
 */
export interface SharedTransport {
  readonly forBus: Effect.Effect<BusTransport, unknown, Scope.Scope>
}

const records = [
  { topic: 'a', payload: '"one"' },
  { topic: 'b', payload: '{"n":2}' },
  { topic: 'a', payload: '"three"' },
]

/** What `BusTransport` promises (plugins/events-bus/src/bus.ts): one offset order every process sees. */
export const busTransportCases: ReadonlyArray<AdapterCase<SharedTransport>> = [
  {
    name: 'a fresh transport has head 0 and nothing to read',
    run: shared =>
      Effect.gen(function* () {
        const transport = yield* shared.forBus
        return { head: yield* transport.head, records: (yield* transport.readAfter(0, 10)).length }
      }),
  },
  {
    name: 'appends get increasing offsets and read back in order',
    run: shared =>
      Effect.gen(function* () {
        const transport = yield* shared.forBus
        const start = yield* transport.head
        const offsets = yield* Effect.forEach(records, record => transport.append(record))
        yield* expect(
          offsets.every((offset, index) => offset > (index === 0 ? start : (offsets[index - 1] ?? start))),
          `offsets are not increasing: ${offsets.join(', ')}`,
        )
        yield* expect((yield* transport.head) === offsets.at(-1), 'head is not the last assigned offset')
        const read = yield* transport.readAfter(start, 10)
        yield* expect(
          read.every((record, index) => record.offset === offsets[index]),
          'readAfter returned other offsets than append assigned',
        )
        return read.map(record => ({ topic: record.topic, payload: record.payload }))
      }),
  },
  {
    name: 'readAfter honours its cursor and limit',
    run: shared =>
      Effect.gen(function* () {
        const transport = yield* shared.forBus
        const offsets = yield* Effect.forEach(records, record => transport.append(record))
        const first = offsets[0] ?? 0
        return {
          limited: (yield* transport.readAfter(first - 1, 2)).map(record => record.payload),
          afterFirst: (yield* transport.readAfter(first, 10)).map(record => record.payload),
          afterLast: (yield* transport.readAfter(offsets.at(-1) ?? 0, 10)).length,
        }
      }),
  },
  {
    name: 'another process sees the same records in the same order',
    run: shared =>
      Effect.gen(function* () {
        const writer = yield* shared.forBus
        const reader = yield* shared.forBus
        yield* Effect.forEach(records, record => writer.append(record))
        return { head: (yield* reader.head) === (yield* writer.head), records: (yield* reader.readAfter(0, 10)).map(record => record.payload) }
      }),
  },
  {
    name: "a bus over one handle delivers another bus's publish",
    run: shared =>
      Effect.gen(function* () {
        const topic = EventTopic.make({ name: 'conformance.ping', schema: Schema.String })
        const publisher = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
        const subscriber = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
        const deliveries = yield* subscriber.subscribe(topic)
        yield* publisher.publish(topic, 'hello')
        yield* publisher.publish(topic, 'again')
        const received = yield* Stream.runCollect(Stream.take(deliveries, 2))
        return [...received].map(delivery => (delivery._tag === 'Event' ? delivery.value : 'Lagged'))
      }),
  },
  {
    name: 'prune keeps recent records',
    run: shared =>
      Effect.gen(function* () {
        const transport = yield* shared.forBus
        yield* transport.append({ topic: 'a', payload: '1' })
        return { pruned: yield* transport.prune, left: (yield* transport.readAfter(0, 10)).length }
      }),
  },
]

/** Runs the event-bus transport suite on each implementation (memory, SQLite, a socket transport…). */
export const busTransportConformance = <R>(options: { readonly implementations: ReadonlyArray<AdapterImplementation<SharedTransport, R>> }) =>
  runAdapterSuite({ suite: 'event-bus transport', cases: busTransportCases, implementations: options.implementations })
