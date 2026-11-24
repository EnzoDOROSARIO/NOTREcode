import {
  errorHints,
  type GenerationInfo,
  InvalidInput,
  type InvokeError,
  type OperationDef,
  type OperationFailed,
  type Participant,
  type StreamKind,
  type UnaryKind,
  type WireError,
} from '@maocode/kernel'
import { Cause, Deferred, Duration, Effect, Latch, Predicate, Queue, Schedule, Schema, type Scope, Stream, SubscriptionRef } from 'effect'
import { Socket } from 'effect/socket'
import { Disconnected, ProtocolError, Unauthenticated } from './errors.ts'
import { type ClientFrame, decodeServerFrame, encodeClientFrame, type ServerFrame } from './protocol.ts'

export { Disconnected, ProtocolError, Unauthenticated } from './errors.ts'

/** What a remote call can fail with besides the operation's own error. */
export type ClientError = InvokeError | Disconnected | Unauthenticated | ProtocolError

export type ConnectionStatus = 'connected' | 'reconnecting' | 'closed'

export interface RequestOptions {
  readonly correlationId?: string
}

export interface TransportClient {
  /** Who the server authenticated this token as. */
  readonly participant: Participant
  /** Waits while reconnecting. A call in flight when the connection drops fails with `Disconnected`: it may have run. */
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: NoInfer<I>, options?: RequestOptions) => Effect.Effect<O, E | ClientError>
  /**
   * Survives reconnects: the client resubscribes with the `cursor` of the last element it received, so an operation
   * that supports resume continues without gaps or duplicates. One that does not restarts from its input.
   */
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: NoInfer<I>, options?: RequestOptions) => Stream.Stream<O, E | ClientError>
  /** The server's current kernel generation, then every change. */
  readonly generations: Stream.Stream<GenerationInfo>
  readonly status: Stream.Stream<ConnectionStatus>
}

export interface ConnectOptions {
  readonly token: string
  /** Delay between reconnect attempts. Default: exponential from 100 ms, capped at 5 s, forever. */
  readonly reconnect?: Schedule.Schedule<unknown>
  readonly openTimeout?: Duration.Input
}

interface Connection {
  readonly send: (frame: ClientFrame) => Effect.Effect<void, Disconnected>
  /** Unary calls sent on this connection; they fail when it drops. */
  readonly pending: Map<string, Deferred.Deferred<unknown, WireError | Disconnected>>
}

interface Subscription {
  readonly id: string
  readonly operation: string
  readonly input: unknown
  readonly correlationId: string | undefined
  readonly queue: Queue.Queue<unknown, WireError | Unauthenticated | Disconnected | Cause.Done>
  cursor: string | undefined
  sentOn: Connection | undefined
  done: boolean
}

const defaultReconnect = Schedule.min([Schedule.exponential(Duration.millis(100)), Schedule.spaced(Duration.seconds(5))])

const invalidValue = (operationId: string) => (error: Schema.SchemaError) =>
  new ProtocolError({ message: `${operationId}: a value does not match the operation's Schema: ${error.message}` })

const invalidInput = (operationId: string) => (error: Schema.SchemaError) =>
  new InvalidInput({ operationId, by: 'client', message: error.message, hint: errorHints.boundaryInput(operationId) })

/** Decodes an operation's own failure with its error Schema, so a remote call fails like a local one. */
const operationError = <E>(operation: { readonly id: string; readonly error?: Schema.Codec<E, unknown> }, failure: OperationFailed) =>
  operation.error === undefined
    ? Effect.fail(new ProtocolError({ message: `${operation.id} failed with an error but declares no error Schema` }))
    : Schema.decodeUnknownEffect(Schema.toCodecJson(operation.error))(failure.error).pipe(
        Effect.mapError(invalidValue(operation.id)),
        Effect.flatMap(Effect.fail),
      )

const dropped = (message: string) => new Disconnected({ message })

/**
 * A participant's connection to a transport server, multiplexing every call by id and reconnecting on its own. The
 * caller provides the `Socket.WebSocketConstructor` (`BrowserSocket.layerWebSocketConstructor` or
 * `NodeSocket.layerWebSocketConstructor`). The token travels in the first frame, so a browser WebSocket works too.
 * Fails with `Unauthenticated` when the token is refused and `Disconnected` when the server cannot be reached; closing
 * the scope disconnects.
 */
export const connect = Effect.fn('client connect')(function* (
  url: string,
  options: ConnectOptions,
): Effect.fn.Return<TransportClient, Disconnected | Unauthenticated | ProtocolError, Scope.Scope | Socket.WebSocketConstructor> {
  const subscriptions = new Map<string, Subscription>()
  const ready = yield* Latch.make(false)
  const welcomed = yield* Deferred.make<{ readonly participant: Participant }, Disconnected | Unauthenticated | ProtocolError>()
  const generation = yield* SubscriptionRef.make<GenerationInfo | undefined>(undefined)
  const status = yield* SubscriptionRef.make<ConnectionStatus>('reconnecting')
  let current: Connection | undefined
  let terminal: Unauthenticated | ProtocolError | Disconnected | undefined
  let nextId = 0

  const setGeneration = (info: GenerationInfo) =>
    SubscriptionRef.update(generation, previous => (previous?.id === info.id && previous.identity === info.identity ? previous : info))

  const subscribeOn = (connection: Connection, subscription: Subscription) =>
    Effect.suspend(() => {
      if (subscription.done || subscription.sentOn === connection) return Effect.void
      subscription.sentOn = connection
      return connection.send({
        _tag: 'Stream',
        id: subscription.id,
        operation: subscription.operation,
        input: subscription.input,
        correlationId: subscription.correlationId,
        cursor: subscription.cursor,
      })
    })

  const finish = (id: string, end: (queue: Subscription['queue']) => void) => {
    const subscription = subscriptions.get(id)
    if (!subscription || subscription.done) return
    subscription.done = true
    end(subscription.queue)
  }

  const route = (connection: Connection, frame: ServerFrame): Effect.Effect<void> => {
    switch (frame._tag) {
      case 'Generation':
        return setGeneration(frame.generation)
      case 'ProtocolError':
        return Effect.logWarning('the server could not decode a frame', frame.message)
      case 'Welcome':
      case 'Rejected':
        return Effect.logWarning('unexpected handshake frame on an open connection', frame._tag)
      case 'Result':
        return Effect.sync(() => {
          const reply = connection.pending.get(frame.id)
          if (reply) Deferred.doneUnsafe(reply, Effect.succeed(frame.output))
        })
      case 'Element':
        return Effect.sync(() => {
          const subscription = subscriptions.get(frame.id)
          if (!subscription || subscription.done) return
          if (frame.cursor !== undefined) subscription.cursor = frame.cursor
          Queue.offerUnsafe(subscription.queue, frame.output)
        })
      case 'Complete':
        return Effect.sync(() => finish(frame.id, Queue.endUnsafe))
      case 'Failure':
        return Effect.sync(() => {
          const reply = connection.pending.get(frame.id)
          if (reply) Deferred.doneUnsafe(reply, Effect.fail(frame.error))
          finish(frame.id, queue => Queue.failCauseUnsafe(queue, Cause.fail(frame.error)))
        })
    }
  }

  const acquireWebSocket = Effect.flatMap(Effect.service(Socket.WebSocketConstructor), makeWebSocket =>
    Effect.acquireRelease(
      Effect.try({ try: () => makeWebSocket(url), catch: cause => new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: 'Unknown', cause }) }) }),
      webSocket => Effect.sync(() => webSocket.close(1000)),
    ),
  )

  /** One connection from dial to drop. Fails before `Welcome`; succeeds when a welcomed connection ends, so backoff restarts. */
  const session = Effect.gen(function* () {
    // One socket per session: a write still pending on a dropped connection fails instead of leaking into the next one.
    const socket = yield* Socket.fromWebSocket(acquireWebSocket, { disableReconnects: true, openTimeout: options.openTimeout })
    const pull = yield* Socket.readerString(socket).pipe(Effect.mapError(error => dropped(`could not reach ${url}: ${error.message}`)))
    const writer = yield* socket.writer
    const connection: Connection = {
      send: frame => writer.write(encodeClientFrame(frame)).pipe(Effect.mapError(error => dropped(error.message))),
      pending: new Map(),
    }
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* ready.close
        current = undefined
        const lost = dropped('the connection dropped while the call was in flight; retry if the operation is safe to repeat')
        for (const reply of connection.pending.values()) Deferred.doneUnsafe(reply, Effect.fail(lost))
        yield* SubscriptionRef.set(status, 'reconnecting')
      }),
    )
    yield* connection.send({ _tag: 'Hello', token: options.token })
    const readRaw = pull.pipe(Effect.mapError(error => dropped(error.message)))
    const [firstRaw, ...rest] = yield* readRaw
    const first = yield* decodeServerFrame(firstRaw).pipe(Effect.mapError(invalidValue('handshake')))
    if (first._tag === 'Rejected') return yield* new Unauthenticated({ reason: first.reason })
    if (first._tag !== 'Welcome') return yield* new ProtocolError({ message: `expected Welcome, got ${first._tag}` })
    yield* setGeneration(first.generation)
    yield* Effect.forEach(Array.from(subscriptions.values()), subscription => subscribeOn(connection, subscription), { discard: true })
    current = connection
    yield* ready.open
    yield* SubscriptionRef.set(status, 'connected')
    yield* Deferred.succeed(welcomed, { participant: first.participant })
    const routeAll = (raws: ReadonlyArray<string>) =>
      Effect.forEach(
        raws,
        raw =>
          decodeServerFrame(raw).pipe(
            Effect.matchEffect({
              onSuccess: frame => route(connection, frame),
              onFailure: error => Effect.logWarning('dropped an undecodable server frame', error.message),
            }),
          ),
        { discard: true },
      )
    yield* routeAll(rest)
    // A drop after Welcome ends the session normally; the loop reconnects.
    yield* readRaw.pipe(
      Effect.flatMap(routeAll),
      Effect.forever,
      Effect.catchTag('Disconnected', error => Effect.logDebug('connection dropped; reconnecting', error.message)),
    )
  }).pipe(Effect.scoped)

  const reconnect = options.reconnect ?? defaultReconnect
  const end = (error: Disconnected | Unauthenticated | ProtocolError) =>
    Effect.gen(function* () {
      terminal = error
      for (const subscription of subscriptions.values()) {
        const reason = error._tag === 'Unauthenticated' ? error : dropped(`${error._tag}: ${error.message}; connect again`)
        subscription.done = true
        Queue.failCauseUnsafe(subscription.queue, Cause.fail(reason))
      }
      yield* Deferred.fail(welcomed, error)
      yield* SubscriptionRef.set(status, 'closed')
      yield* ready.open
    })
  // The first attempt fails `connect` at once; later drops retry with backoff until the scope closes or the token is refused.
  yield* session.pipe(
    Effect.andThen(Effect.forever(Effect.retry(session, { schedule: reconnect, while: error => error._tag === 'Disconnected' }))),
    Effect.catch(end),
    Effect.forkScoped,
  )
  const welcome = yield* Deferred.await(welcomed)

  const awaitConnection: Effect.Effect<Connection, Disconnected | Unauthenticated | ProtocolError> = ready.whenOpen(
    Effect.suspend(() => {
      if (current) return Effect.succeed(current)
      if (terminal) return Effect.fail(terminal)
      return awaitConnection
    }),
  )

  const invoke: TransportClient['invoke'] = (operation, input, requestOptions) =>
    Effect.gen(function* () {
      const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(Effect.mapError(invalidInput(operation.id)))
      const id = `r${++nextId}`
      const connection = yield* awaitConnection
      const reply = Deferred.makeUnsafe<unknown, WireError | Disconnected>()
      connection.pending.set(id, reply)
      const output = yield* connection.send({ _tag: 'Invoke', id, operation: operation.id, input: encoded, correlationId: requestOptions?.correlationId }).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.onInterrupt(() =>
          connection.send({ _tag: 'Cancel', id }).pipe(
            // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a dropped connection already cancelled the call
            Effect.catchTag('Disconnected', () => Effect.void),
          ),
        ),
        Effect.ensuring(Effect.sync(() => connection.pending.delete(id))),
      )
      return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(output).pipe(Effect.mapError(invalidValue(operation.id)))
    }).pipe(Effect.catchTag('OperationFailed', failure => operationError(operation, failure)))

  const stream: TransportClient['stream'] = (operation, input, requestOptions) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(Effect.mapError(invalidInput(operation.id)))
        const id = `s${++nextId}`
        // audit-justified unbounded-queue: one socket reader feeds every stream; a bounded queue would stall all of them behind one slow consumer until the protocol has flow control
        const queue = yield* Effect.acquireRelease(Queue.unbounded<unknown, WireError | Unauthenticated | Disconnected | Cause.Done>(), () =>
          Effect.suspend(() => {
            const subscription = subscriptions.get(id)
            subscriptions.delete(id)
            if (!subscription || subscription.done || !current || subscription.sentOn !== current) return Effect.void
            return current.send({ _tag: 'Cancel', id }).pipe(
              // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a dropped connection has no stream left to cancel
              Effect.catchTag('Disconnected', () => Effect.void),
            )
          }),
        )
        const subscription: Subscription = {
          id,
          operation: operation.id,
          input: encoded,
          correlationId: requestOptions?.correlationId,
          queue,
          cursor: undefined,
          sentOn: undefined,
          done: false,
        }
        subscriptions.set(id, subscription)
        yield* Effect.flatMap(awaitConnection, connection => subscribeOn(connection, subscription))
        const decodeOutput = Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))
        return Stream.fromQueue(queue).pipe(Stream.mapEffect(output => decodeOutput(output).pipe(Effect.mapError(invalidValue(operation.id)))))
      }),
    ).pipe(Stream.catchTag('OperationFailed', failure => Stream.fromEffect(operationError(operation, failure))))

  return {
    participant: welcome.participant,
    invoke,
    stream,
    generations: SubscriptionRef.changes(generation).pipe(Stream.filter(Predicate.isNotUndefined)),
    status: SubscriptionRef.changes(status),
  }
})
