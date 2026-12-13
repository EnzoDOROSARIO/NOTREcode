import { Cause, Effect, Exit, Option, Queue, Ref, Scope, Semaphore, Schema, Stream } from 'effect'
import { OperationFailed, StreamStopped, type WireError } from '@notrecode/kernel/errors'
import { defectCorrelationId } from './protocol.ts'

/**
 * A consumer that fell further behind than the hub buffers, so it stopped getting elements. `cursor` is the last one the
 * hub queued for it (null when none carried a cursor): it still reads every queued element before this failure, so it
 * resumes by subscribing again from there, missing nothing and receiving nothing twice.
 */
// audit-justified error-hint: control flow inside the transport; the server answers it with a Lagged frame or an OperationFailed whose hint says to subscribe again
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
  /**
   * The cursor of the last element queued for this consumer: where it resumes once dropped. A dropped queue still drains
   * what it holds, so this is also the last element it will have received.
   */
  queued: string | undefined
}

interface Entry {
  readonly subscribers: Ref.Ref<ReadonlyArray<Subscriber>>
  /** Closing it interrupts the one fiber reading the source, once the last consumer left. */
  readonly scope: Scope.Closeable
  /**
   * Set by the terminal step of the pump: the source ended or failed, so it took no consumer after that. A consumer
   * attaching later reads a run of its own instead of waiting for elements a finished run will never produce.
   */
  readonly terminal: Ref.Ref<boolean>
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
    if (Queue.offerUnsafe(subscriber.queue, event)) {
      if (event._tag === 'Element' && event.element.cursor !== undefined) subscriber.queued = event.element.cursor
      return true
    }
    Queue.failCauseUnsafe(subscriber.queue, Cause.fail(new StreamConsumerLagged({ cursor: subscriber.queued ?? null })))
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
      readonly entry: Entry
      readonly subscribers: Ref.Ref<ReadonlyArray<Subscriber>>
      readonly source: Stream.Stream<SharedElement, WireError>
      readonly operationId: string
    }) =>
      options.source.pipe(
        Stream.runForEach(element => fanOut(options.subscribers, { _tag: 'Element', element })),
        Effect.exit,
        Effect.flatMap(exit =>
          // Ending the run and retiring its entry is one step under the lock attach uses: a consumer arriving at that
          // moment either joins a live run or starts its own, never one whose End has already been fanned out.
          lock.withPermit(
            Effect.gen(function* () {
              yield* Ref.set(options.entry.terminal, true)
              if (Exit.isSuccess(exit)) return yield* fanOut(options.subscribers, { _tag: 'End' })
              // A typed failure crosses as itself. A defect stays on this server: it is logged once under an id, and the
              // consumers get that id instead of a stack that names paths and library internals.
              const wire = Cause.findErrorOption(exit.cause)
              if (Option.isSome(wire)) return yield* fanOut(options.subscribers, { _tag: 'Failure', error: wire.value })
              const correlationId = yield* defectCorrelationId
              yield* Effect.logError('shared stream defect', { operationId: options.operationId, correlationId }, exit.cause)
              yield* fanOut(options.subscribers, { _tag: 'Failure', error: defectOf(options.operationId, correlationId) })
            }),
          ),
        ),
      )

    /** Joins the live run for `key`, or starts one, and answers the entry this subscriber is now on. */
    const attach = (options: {
      readonly key: string
      readonly subscriber: Subscriber
      readonly source: Stream.Stream<SharedElement, WireError>
      readonly operationId: string
    }): Effect.Effect<Entry> =>
      Effect.gen(function* () {
        const current = yield* Ref.get(entries)
        const existing = current.get(options.key)
        if (existing !== undefined && !(yield* Ref.get(existing.terminal))) {
          yield* Ref.update(existing.subscribers, list => [...list, options.subscriber])
          return existing
        }
        const subscribers = yield* Ref.make<ReadonlyArray<Subscriber>>([options.subscriber])
        const scope = yield* Scope.make()
        const entry: Entry = { subscribers, scope, terminal: yield* Ref.make(false) }
        // A terminal entry keeps serving the consumers still on it and they retire it when they leave; the key itself
        // takes the new run now, so their detach can no longer find a replacement entry to remove.
        yield* Ref.update(entries, map => new Map(map).set(options.key, entry))
        yield* Effect.forkIn(pump({ entry, subscribers, source: options.source, operationId: options.operationId }), scope)

        return entry
      })

    const detach = (key: string, subscriber: Subscriber, entry: Entry) =>
      Effect.gen(function* () {
        const retired = yield* lock.withPermit(
          Effect.gen(function* () {
            const remaining = (yield* Ref.get(entry.subscribers)).filter(kept => kept !== subscriber)
            yield* Ref.set(entry.subscribers, remaining)
            if (remaining.length > 0) return false
            // Only the entry this subscriber was on leaves the index: a terminal one replaced for the same key keeps it.
            yield* Ref.update(entries, map => {
              if (map.get(key) !== entry) return map
              const next = new Map(map)
              next.delete(key)
              return next
            })

            return true
          }),
        )
        // Closing the scope waits for the pump fiber, which takes the same lock to retire its entry: never hold it here.
        if (retired) yield* Scope.close(entry.scope, Exit.void)
      })

    const subscribe: StreamHubShape['subscribe'] = ({ key, operationId, source }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscriber: Subscriber = { queue: yield* Queue.bounded<HubEvent, StreamConsumerLagged>(buffer), queued: undefined }
          const entry = yield* lock.withPermit(attach({ key, subscriber, source, operationId }))

          return Stream.fromQueue(subscriber.queue).pipe(
            Stream.takeWhile(event => event._tag !== 'End'),
            Stream.mapEffect(event => (event._tag === 'Element' ? Effect.succeed(event.element) : Effect.fail(event.error))),
            Stream.ensuring(detach(key, subscriber, entry)),
          )
        }),
      )

    return { subscribe }
  })

/** The `StreamStopped` a fanout operation declares, as it crosses the wire inside `OperationFailed`. */
export const encodeStopped = Schema.encodeSync(StreamStopped)

/**
 * The failure a subscriber reads when the run it shared died: the id the hub logged the cause under, never the cause. A
 * stack names paths and library internals, and this error crosses to every subscriber of that run.
 */
const defectOf = (operationId: string, correlationId: string): OperationFailed => {
  const hint = 'Subscribe again: the shared stream this consumer followed stopped with an unexpected failure.'
  return new OperationFailed({
    operationId,
    error: encodeStopped(new StreamStopped({ message: 'the stream failed without a wire error', correlationId, hint })),
    hint,
  })
}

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
