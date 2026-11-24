import { Context, Effect, Layer, Option, PubSub, Schedule, Schema, type Scope, Stream } from 'effect'

/** A named, typed feed. The schema encodes values for transports that cross a process boundary. */
export interface EventTopic<A> {
  readonly name: string
  readonly schema: Schema.Codec<A, unknown>
}

export const EventTopic = {
  make: <A>(options: { readonly name: string; readonly schema: Schema.Codec<A, unknown> }): EventTopic<A> => ({ name: options.name, schema: options.schema }),
}

/**
 * A subscriber fell further behind than the topic retains: events after `missedFrom - 1` up to and including
 * `resumeCursor` are gone for it, and delivery continues after `resumeCursor`. Offsets are bus offsets, not domain
 * cursors: the operation that owns the feed reconciles from its own store (re-reads after its last domain cursor or
 * re-sends a snapshot), so a lag costs a re-read, never memory.
 */
export const BusLagged = Schema.TaggedStruct('Lagged', {
  missedFrom: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  resumeCursor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type BusLagged = typeof BusLagged.Type

export type Delivery<A> = { readonly _tag: 'Event'; readonly offset: number; readonly value: A } | BusLagged

/** One record of a cross-process transport: a topic, the JSON of the value and the offset the transport assigned. */
export interface BusRecord {
  readonly offset: number
  readonly topic: string
  readonly payload: string
}

export class BusTransportFailure extends Schema.TaggedError<BusTransportFailure>()('BusTransportFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * Where a cross-process bus writes and reads records. Every process sharing the transport sees every record, its own
 * included, in one offset order; the bus never delivers a local publish except through the transport, so all
 * subscribers of a topic see the same order.
 */
export interface BusTransport {
  readonly name: string
  /** The newest offset; a bus starts reading after it, so a new process never replays history. */
  readonly head: Effect.Effect<number, BusTransportFailure>
  readonly append: (record: { readonly topic: string; readonly payload: string }) => Effect.Effect<void, BusTransportFailure>
  /** Records after `offset`, oldest first, at most `limit`. */
  readonly readAfter: (offset: number, limit: number) => Effect.Effect<ReadonlyArray<BusRecord>, BusTransportFailure>
  /** Returns when new records may exist: a local append, a server push, or the poll interval. */
  readonly wait: Effect.Effect<void>
  /** Applies the transport's retention; returns how many records it dropped. */
  readonly prune: Effect.Effect<number, BusTransportFailure>
}

export interface EventBusShape {
  /** `in-process`, or the transport name (`sqlite`, …). */
  readonly backend: string
  /** Never fails: a value that cannot reach the transport is logged and dropped; watchers reconcile from their store. */
  readonly publish: <A>(topic: EventTopic<A>, value: A) => Effect.Effect<void>
  /**
   * Starts delivery at the current head: open it before reading a snapshot, so nothing committed after the read is
   * missed. Memory is bounded by the topic capacity; a subscriber that falls further behind gets one `Lagged`.
   */
  readonly subscribe: <A>(topic: EventTopic<A>) => Effect.Effect<Stream.Stream<Delivery<A>>, never, Scope.Scope>
}

export class EventBus extends Context.Service<EventBus, EventBusShape>()('maocode/events-bus/EventBus') {}

export const defaultCapacity = 1_024
const readBatch = 256

interface Entry {
  readonly offset: number
  readonly value: unknown
}

/**
 * The bounded log of one topic in this process. Every subscriber reads it with its own cursor, so a slow subscriber
 * holds no queue: it falls behind the evicted range and gets a `Lagged`.
 */
interface TopicLog {
  readonly name: string
  readonly decode: (payload: string) => Effect.Effect<unknown, Schema.SchemaError>
  readonly encode: (value: unknown) => Effect.Effect<string, Schema.SchemaError>
  readonly entries: Array<Entry>
  /** Offset of the newest entry evicted for capacity; a cursor below it lagged. */
  evictedThrough: number
  head: number
  /** Capacity 1, sliding: a waiting subscriber needs to know that something arrived, not what. */
  readonly signal: PubSub.PubSub<void>
}

const append = (log: TopicLog, capacity: number, entry: Entry) => {
  log.entries.push(entry)
  if (log.entries.length > capacity) log.evictedThrough = log.entries.shift()?.offset ?? log.evictedThrough
  log.head = entry.offset
  PubSub.publishUnsafe(log.signal, undefined)
}

/** Index of the first entry after `cursor` (entries are in offset order). */
const firstAfter = (entries: ReadonlyArray<Entry>, cursor: number) => {
  let low = 0
  let high = entries.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((entries[middle]?.offset ?? Number.POSITIVE_INFINITY) <= cursor) low = middle + 1
    else high = middle
  }
  return low
}

const read = <A>(log: TopicLog, cursor: number) => {
  const lagged = cursor < log.evictedThrough
  const from = lagged ? log.evictedThrough : cursor
  const events = log.entries.slice(firstAfter(log.entries, from)).map(
    // SAFETY: the log of a topic only holds values its schema decoded or its typed publisher appended.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- erased per-topic storage
    entry => ({ _tag: 'Event' as const, offset: entry.offset, value: entry.value as A }),
  )
  const deliveries: ReadonlyArray<Delivery<A>> = lagged ? [{ _tag: 'Lagged', missedFrom: cursor + 1, resumeCursor: log.evictedThrough }, ...events] : events
  return { cursor: events.at(-1)?.offset ?? from, deliveries }
}

const makeLogs = (capacity: number) => {
  const logs = new Map<string, TopicLog>()
  const logFor = <A>(topic: EventTopic<A>) =>
    Effect.gen(function* () {
      const existing = logs.get(topic.name)
      if (existing) return existing
      const signal = yield* PubSub.sliding<void>(1)
      const json = Schema.fromJsonString(Schema.toCodecJson(topic.schema))
      const decode = Schema.decodeUnknownEffect(json)
      const encode = Schema.encodeUnknownEffect(json)
      const created: TopicLog = { name: topic.name, decode, encode, entries: [], evictedThrough: 0, head: 0, signal }
      const log = logs.get(topic.name) ?? created
      logs.set(topic.name, log)
      return log
    })

  const subscribe = <A>(topic: EventTopic<A>) =>
    Effect.gen(function* () {
      const log = yield* logFor(topic)
      const signal = yield* PubSub.subscribe(log.signal)
      let cursor = log.head
      const next: Effect.Effect<ReadonlyArray<Delivery<A>>> = Effect.suspend(() => {
        const batch = read<A>(log, cursor)
        cursor = batch.cursor
        return batch.deliveries.length > 0 ? Effect.succeed(batch.deliveries) : Effect.andThen(PubSub.take(signal), next)
      })
      return Stream.fromEffectRepeat(next).pipe(Stream.flattenIterable)
    })

  return { logs, logFor, subscribe, append: (log: TopicLog, entry: Entry) => append(log, capacity, entry) }
}

export interface InProcessOptions {
  /** Events each topic retains for slow subscribers before they lag. Default 1024. */
  readonly capacity?: number | undefined
}

const inProcess = (options: InProcessOptions = {}) =>
  Effect.sync(() => {
    const logs = makeLogs(options.capacity ?? defaultCapacity)
    let offset = 0
    const shape: EventBusShape = {
      backend: 'in-process',
      publish: (topic, value) =>
        Effect.map(logs.logFor(topic), log => {
          offset += 1
          logs.append(log, { offset, value })
        }),
      subscribe: logs.subscribe,
    }
    return shape
  })

export interface TransportOptions extends InProcessOptions {
  readonly transport: BusTransport
  /** How often the transport's retention runs. Default one minute. */
  readonly pruneEveryMs?: number | undefined
}

const warnDropped = (topic: string) =>
  Effect.catchCause(cause =>
    Effect.logWarning(`events-bus: an event on ${topic} did not reach the transport; open watchers re-read their store on the next change or reconnect`, {
      cause: String(cause),
    }),
  )

/**
 * A bus over a transport: publishes append records, one follower fiber per process reads them back into the topic logs
 * (records of topics nobody here subscribed to are skipped). Needs a scope: the follower lives as long as it.
 */
const overTransport = (options: TransportOptions) =>
  Effect.gen(function* () {
    const transport = options.transport
    const logs = makeLogs(options.capacity ?? defaultCapacity)
    let after = yield* transport.head.pipe(Effect.orElseSucceed(() => 0))
    const ingest = (record: BusRecord) => {
      const log = logs.logs.get(record.topic)
      if (log === undefined) return Effect.void
      return log.decode(record.payload).pipe(
        Effect.map(value => logs.append(log, { offset: record.offset, value })),
        Effect.catch(error =>
          Effect.logWarning(`events-bus: skipped a ${record.topic} record that does not decode`, { offset: record.offset, error: error.message }),
        ),
      )
    }
    const poll = Effect.gen(function* () {
      const records = yield* transport.readAfter(after, readBatch)
      yield* Effect.forEach(records, ingest, { discard: true })
      after = records.at(-1)?.offset ?? after
      if (records.length < readBatch) yield* transport.wait
    })
    yield* poll.pipe(
      Effect.catch(error => Effect.andThen(Effect.logWarning('events-bus: reading the transport failed; retrying', { error: error.message }), transport.wait)),
      Effect.forever,
      Effect.withSpan('events-bus follow', { attributes: { transport: transport.name } }),
      Effect.forkScoped,
    )
    yield* transport.prune.pipe(
      Effect.catch(error => Effect.logWarning('events-bus: retention failed; the next round retries', { error: error.message })),
      Effect.repeat(Schedule.spaced(options.pruneEveryMs ?? 60_000)),
      Effect.forkScoped,
    )
    const shape: EventBusShape = {
      backend: transport.name,
      publish: (topic, value) =>
        Effect.gen(function* () {
          const log = yield* logs.logFor(topic)
          const payload = yield* log.encode(value)
          yield* transport.append({ topic: topic.name, payload })
        }).pipe(warnDropped(topic.name)),
      subscribe: logs.subscribe,
    }
    return shape
  })

/** Fallback buses for setups that run without an `EventBus` service, one per key, so a plugin reload keeps its feeds. */
const fallbacks = new WeakMap<WeakKey, EventBusShape>()

export const EventBuses = {
  inProcess,
  overTransport,
  layerInProcess: (options: InProcessOptions = {}) => Layer.effect(EventBus, inProcess(options)),
  layerTransport: (options: TransportOptions) => Layer.effect(EventBus, overTransport(options)),
  /**
   * The `EventBus` the entry point provides, else an in-process bus shared by everything resolving with the same key
   * (a plugin passes its `SqlClient`, so the feeds outlive a reload of the plugin), else a fresh in-process bus.
   */
  resolve: (key?: WeakKey) =>
    Effect.gen(function* () {
      const provided = yield* Effect.serviceOption(EventBus)
      if (Option.isSome(provided)) return provided.value
      const existing = key === undefined ? undefined : fallbacks.get(key)
      if (existing) return existing
      const created = yield* inProcess()
      if (key === undefined) return created
      const bus = fallbacks.get(key) ?? created
      fallbacks.set(key, bus)
      return bus
    }),
}
