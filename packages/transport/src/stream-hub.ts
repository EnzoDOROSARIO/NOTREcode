import { Cause, Effect, Exit, Option, Queue, Ref, Scope, Semaphore, Schema, Stream } from 'effect'
import { OperationFailed, type WireError } from '@maocode/kernel'

/**
 * A consumer that fell further behind than the hub buffers, so it stopped getting elements. `cursor` is the last one it
 * actually received (null when it received none): with a cursor it resumes by subscribing again from there.
 */
export class StreamConsumerLagged extends Schema.TaggedError<StreamConsumerLagged>()('StreamConsumerLagged', {
  cursor: Schema.NullOr(Schema.String),
}) {}

/**
 * One element of a stream: the encoded output, the resume cursor it carries and that output as JSON. Every subscriber
 * of one element sends the same payload, whatever its stream id, so the bytes are made once.
 */
export interface SharedElement {
  readonly output: unknown
  readonly cursor: string | undefined
  readonly encoded: string
}

type HubEvent =
  | { readonly _tag: 'Element'; readonly element: SharedElement }
  | { readonly _tag: 'Failure'; readonly error: WireError }
  | { readonly _tag: 'End' }

interface Subscriber {
  readonly queue: Queue.Queue<HubEvent, StreamConsumerLagged>
  /** The last cursor this consumer's socket received, kept by its connection: where a lagged consumer resumes. */
  readonly delivered: Ref.Ref<string | undefined>
}

interface Entry {
  readonly subscribers: Ref.Ref<ReadonlyArray<Subscriber>>
  /** Closing it interrupts the one fiber reading the source, once the last consumer left. */
  readonly scope: Scope.Closeable
}

export interface StreamHubShape {
  /**
   * The elements of `source`, read once for every consumer that asks for the same key and fanned out to all of them.
   * A consumer starts on the next element; the source runs for as long as at least one consumer is subscribed.
   */
  readonly subscribe: (options: {
    readonly key: string
    readonly operationId: string
    readonly source: Stream.Stream<SharedElement, WireError>
    readonly delivered: Ref.Ref<string | undefined>
  }) => Stream.Stream<SharedElement, WireError | StreamConsumerLagged>
}

/**
 * Elements one consumer may fall behind before the hub stops buffering for it: the same budget a flow-controlled stream
 * reads ahead (`server.streamBuffer`), so a consumer that would have lagged on its own buffers the same way here.
 */
const defaultBuffer = 256

/** An offer to one consumer: kept when the element fits, else stopped with where that consumer can resume. */
const offer =
  (subscriber: Subscriber) =>
  (event: HubEvent): boolean => {
    if (Queue.offerUnsafe(subscriber.queue, event)) return true
    Queue.failCauseUnsafe(subscriber.queue, Cause.fail(new StreamConsumerLagged({ cursor: Ref.getUnsafe(subscriber.delivered) ?? null })))
    return false
  }

export const makeStreamHub = (options: { readonly buffer?: number } = {}): Effect.Effect<StreamHubShape> =>
  Effect.gen(function* () {
    const buffer = options.buffer ?? defaultBuffer
    const entries = yield* Ref.make<ReadonlyMap<string, Entry>>(new Map())
    const lock = yield* Semaphore.make(1)

    const fanOut = (subscribers: Ref.Ref<ReadonlyArray<Subscriber>>, event: HubEvent) =>
      Ref.modify(subscribers, list => [undefined, list.filter(subscriber => offer(subscriber)(event))])

    const pump = (options: {
      readonly subscribers: Ref.Ref<ReadonlyArray<Subscriber>>
      readonly source: Stream.Stream<SharedElement, WireError>
      readonly operationId: string
    }) =>
      options.source.pipe(
        Stream.runForEach(element => fanOut(options.subscribers, { _tag: 'Element', element })),
        Effect.exit,
        Effect.flatMap(exit =>
          fanOut(options.subscribers, Exit.isSuccess(exit) ? { _tag: 'End' } : { _tag: 'Failure', error: errorOf(options.operationId, exit.cause) }),
        ),
      )

    const attach = (options: {
      readonly key: string
      readonly subscriber: Subscriber
      readonly source: Stream.Stream<SharedElement, WireError>
      readonly operationId: string
    }) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(entries)
        const existing = current.get(options.key)
        if (existing !== undefined) {
          yield* Ref.update(existing.subscribers, list => [...list, options.subscriber])
          return
        }
        const subscribers = yield* Ref.make<ReadonlyArray<Subscriber>>([options.subscriber])
        const scope = yield* Scope.make()
        yield* Ref.update(entries, map => new Map(map).set(options.key, { subscribers, scope }))
        yield* Effect.forkIn(pump({ subscribers, source: options.source, operationId: options.operationId }), scope)
      })

    const detach = (key: string, subscriber: Subscriber) =>
      Effect.gen(function* () {
        const entry = (yield* Ref.get(entries)).get(key)
        if (entry === undefined) return
        const remaining = (yield* Ref.get(entry.subscribers)).filter(kept => kept !== subscriber)
        yield* Ref.set(entry.subscribers, remaining)
        if (remaining.length > 0) return
        yield* Ref.update(entries, map => {
          const next = new Map(map)
          next.delete(key)
          return next
        })
        yield* Scope.close(entry.scope, Exit.void)
      })

    const subscribe: StreamHubShape['subscribe'] = ({ key, operationId, source, delivered }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscriber: Subscriber = { queue: yield* Queue.bounded<HubEvent, StreamConsumerLagged>(buffer), delivered }
          yield* lock.withPermit(attach({ key, subscriber, source, operationId }))
          return Stream.fromQueue(subscriber.queue).pipe(
            Stream.takeWhile(event => event._tag !== 'End'),
            Stream.mapEffect(event => (event._tag === 'Element' ? Effect.succeed(event.element) : Effect.fail(event.error))),
            Stream.ensuring(lock.withPermit(detach(key, subscriber))),
          )
        }),
      )

    return { subscribe }
  })

const errorOf = (operationId: string, cause: Cause.Cause<WireError>): WireError =>
  Option.getOrElse(Cause.findErrorOption(cause), () => {
    const hint = 'Subscribe again: the shared stream this consumer followed stopped with an unexpected failure.'
    return new OperationFailed({ operationId, error: { message: 'the stream failed without a wire error', cause: Cause.pretty(cause) }, hint })
  })

/**
 * What makes two subscriptions the same read, so they may share one encoded source: the operation, the exact input (a
 * resume cursor included) and the caller — everything an authorization, a scope or a policy contribution matches on.
 * Elements two callers receive may differ (redaction, owner-only rows), so the caller is part of the key.
 */
export const streamKey = (options: {
  readonly operation: string
  readonly input: unknown
  readonly participant: unknown
  readonly scope: unknown
  readonly owner: boolean
  readonly grant: ReadonlySet<string> | undefined
}): string =>
  // Compared by JSON text: two callers whose values are equal but whose fields were written in another order do not
  // share a run, which costs one encoding and never correctness.
  [
    options.operation,
    JSON.stringify(options.input),
    JSON.stringify(options.participant),
    JSON.stringify(options.scope),
    String(options.owner),
    options.grant === undefined ? '*' : [...options.grant].sort().join(','),
  ].join('\u0000')
