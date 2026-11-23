import type { OperationDef, StreamKind, UnaryKind, WireError } from '@maocode/kernel'
import { Cause, Deferred, Effect, Predicate, Queue, Schema, type Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { type ClientFrame, decodeServerFrame, encodeClientFrame, type ServerFrame } from './protocol.ts'

export class RemoteFailure extends Schema.TaggedError<RemoteFailure>()('RemoteFailure', { tag: Schema.String, detail: Schema.String }) {}

export interface Client {
  readonly invoke: <I, O, E>(
    operation: OperationDef<I, O, E, UnaryKind>,
    input: I,
    options?: { readonly correlationId?: string },
  ) => Effect.Effect<O, RemoteFailure>
  readonly subscribe: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I) => Stream.Stream<O, RemoteFailure>
}

const remote = (error: WireError) =>
  new RemoteFailure({ tag: error._tag, detail: error._tag === 'OperationFailed' ? JSON.stringify(error.error) : error.message })

// The `ws` constructor reports a refused handshake as "Unexpected server response: <status>"; the WebSocket API exposes no status.
const openFailure = (error: Socket.SocketError) =>
  error.reason._tag === 'SocketOpenError' && /\b401\b/.test(String(Predicate.hasProperty(error.reason.cause, 'message') ? error.reason.cause.message : ''))
    ? new RemoteFailure({ tag: 'Unauthorized', detail: 'handshake refused with HTTP 401' })
    : new RemoteFailure({ tag: 'ConnectFailed', detail: error.message })

/** A participant's connection to an installation. Closing the scope disconnects. */
export const connect = Effect.fn('client connect')(function* (options: {
  readonly url: string
  readonly token: string
}): Effect.fn.Return<Client, RemoteFailure, Scope.Scope | Socket.WebSocketConstructor> {
  const pending = new Map<string, Deferred.Deferred<unknown, RemoteFailure>>()
  const streams = new Map<string, Queue.Queue<unknown, RemoteFailure | Cause.Done>>()
  let nextId = 0

  const route = (frame: ServerFrame) => {
    switch (frame._tag) {
      case 'Result': {
        const deferred = pending.get(frame.id)
        if (deferred) Deferred.doneUnsafe(deferred, Effect.succeed(frame.output))
        return
      }
      case 'Element': {
        const queue = streams.get(frame.id)
        if (queue) Queue.offerUnsafe(queue, frame.output)
        return
      }
      case 'Complete': {
        const queue = streams.get(frame.id)
        if (queue) Queue.endUnsafe(queue)
        return
      }
      case 'Failure': {
        const deferred = pending.get(frame.id)
        if (deferred) Deferred.doneUnsafe(deferred, Effect.fail(remote(frame.error)))
        const queue = streams.get(frame.id)
        if (queue) Queue.failCauseUnsafe(queue, Cause.fail(remote(frame.error)))
      }
    }
  }

  const socket = yield* Socket.makeWebSocket(options.url, { headers: { authorization: `Bearer ${options.token}` } })
  // Acquiring the reader opens the connection, so a refused handshake fails `connect` itself.
  const pull = yield* Socket.readerString(socket).pipe(Effect.mapError(openFailure))
  const writer = yield* socket.writer
  const send = (frame: ClientFrame) =>
    writer.write(encodeClientFrame(frame)).pipe(Effect.mapError(error => new RemoteFailure({ tag: 'Disconnected', detail: error.message })))
  yield* pull.pipe(
    Effect.flatMap(frames =>
      Effect.forEach(frames, raw => decodeServerFrame(raw).pipe(Effect.match({ onSuccess: route, onFailure: () => undefined })), { discard: true }),
    ),
    Effect.forever,
    Effect.ensuring(Effect.sync(() => streams.forEach(queue => Queue.endUnsafe(queue)))),
    // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- the socket closing ends the read loop; open streams were ended above
    Effect.catchTag('SocketError', () => Effect.void),
    Effect.forkScoped,
  )

  const invoke: Client['invoke'] = (operation, input, invokeOptions) =>
    Effect.gen(function* () {
      const id = `r${++nextId}`
      const deferred = Deferred.makeUnsafe<unknown, RemoteFailure>()
      pending.set(id, deferred)
      const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input)
      yield* send({
        _tag: 'Invoke',
        id,
        operation: operation.id,
        input: encoded,
        ...(invokeOptions?.correlationId ? { correlationId: invokeOptions.correlationId } : {}),
      })
      const output = yield* Deferred.await(deferred).pipe(Effect.ensuring(Effect.sync(() => pending.delete(id))))
      return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(output)
    }).pipe(Effect.mapError(error => (error instanceof RemoteFailure ? error : new RemoteFailure({ tag: 'SchemaError', detail: error.message }))))

  const subscribe: Client['subscribe'] = (operation, input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const id = `s${++nextId}`
        const queue = yield* Effect.acquireRelease(Queue.unbounded<unknown, RemoteFailure | Cause.Done>(), () =>
          Effect.sync(() => streams.delete(id)).pipe(
            Effect.andThen(send({ _tag: 'Unsubscribe', id })),
            // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a closed socket has no subscription left to cancel
            Effect.catchTag('RemoteFailure', () => Effect.void),
          ),
        )
        streams.set(id, queue)
        const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input)
        yield* send({ _tag: 'Subscribe', id, operation: operation.id, input: encoded })
        const decodeOutput = Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))
        return Stream.fromQueue(queue).pipe(Stream.mapEffect(output => decodeOutput(output)))
      }),
    ).pipe(Stream.mapError(error => (error instanceof RemoteFailure ? error : new RemoteFailure({ tag: 'SchemaError', detail: error.message }))))

  return { invoke, subscribe }
})
