import type { OperationDef, StreamKind, UnaryKind } from '@maocode/kernel'
import { Cause, Deferred, Effect, Queue, Schema, type Scope, Stream } from 'effect'
import { WebSocket } from 'ws'
import { decodeServerFrame, encodeFrame, type FailureInfo, type ServerFrame } from './protocol.ts'

export class RemoteFailure extends Schema.TaggedError<RemoteFailure>()('RemoteFailure', { tag: Schema.String, detail: Schema.String }) {}

export interface Client {
  readonly invoke: <I, O, E>(
    operation: OperationDef<I, O, E, UnaryKind>,
    input: I,
    options?: { readonly correlationId?: string },
  ) => Effect.Effect<O, RemoteFailure>
  readonly subscribe: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I) => Stream.Stream<O, RemoteFailure>
}

const remote = (error: FailureInfo) => new RemoteFailure({ tag: error.tag, detail: error.message })

/** A participant's connection to an installation. Closing the scope disconnects. */
export const connect = Effect.fn('client connect')(function* (options: {
  readonly url: string
  readonly token: string
}): Effect.fn.Return<Client, RemoteFailure, Scope.Scope> {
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

  const socket = yield* Effect.acquireRelease(
    Effect.callback<WebSocket, RemoteFailure>(resume => {
      const ws = new WebSocket(options.url, { headers: { authorization: `Bearer ${options.token}` } })
      ws.on('message', data => {
        const exit = Effect.runSyncExit(decodeServerFrame(data.toString()))
        if (exit._tag === 'Success') route(exit.value)
      })
      ws.on('close', () => {
        for (const queue of streams.values()) Queue.endUnsafe(queue)
      })
      ws.once('open', () => resume(Effect.succeed(ws)))
      ws.once('unexpected-response', (_request, response) =>
        resume(Effect.fail(new RemoteFailure({ tag: 'Unauthorized', detail: `handshake refused with HTTP ${response.statusCode}` }))),
      )
      ws.once('error', error => resume(Effect.fail(new RemoteFailure({ tag: 'ConnectFailed', detail: error.message }))))
    }),
    ws =>
      Effect.callback<void>(resume => {
        if (ws.readyState === WebSocket.CLOSED) return resume(Effect.void)
        ws.once('close', () => resume(Effect.void))
        ws.close()
      }),
  )

  const invoke: Client['invoke'] = (operation, input, invokeOptions) =>
    Effect.gen(function* () {
      const id = `r${++nextId}`
      const deferred = Deferred.makeUnsafe<unknown, RemoteFailure>()
      pending.set(id, deferred)
      const encoded = yield* Schema.encodeUnknownEffect(operation.input)(input)
      socket.send(
        encodeFrame({
          _tag: 'Invoke',
          id,
          operation: operation.id,
          input: encoded,
          ...(invokeOptions?.correlationId ? { correlationId: invokeOptions.correlationId } : {}),
        }),
      )
      const output = yield* Deferred.await(deferred).pipe(Effect.ensuring(Effect.sync(() => pending.delete(id))))
      return yield* Schema.decodeUnknownEffect(operation.output)(output)
    }).pipe(Effect.mapError(error => (error instanceof RemoteFailure ? error : new RemoteFailure({ tag: 'SchemaError', detail: error.message }))))

  const subscribe: Client['subscribe'] = (operation, input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const id = `s${++nextId}`
        const queue = yield* Effect.acquireRelease(Queue.unbounded<unknown, RemoteFailure | Cause.Done>(), () =>
          Effect.sync(() => {
            streams.delete(id)
            if (socket.readyState === WebSocket.OPEN) socket.send(encodeFrame({ _tag: 'Unsubscribe', id }))
          }),
        )
        streams.set(id, queue)
        const encoded = yield* Schema.encodeUnknownEffect(operation.input)(input)
        socket.send(encodeFrame({ _tag: 'Subscribe', id, operation: operation.id, input: encoded }))
        const decodeOutput = Schema.decodeUnknownEffect(operation.output)
        return Stream.fromQueue(queue).pipe(Stream.mapEffect(output => decodeOutput(output)))
      }),
    ).pipe(Stream.mapError(error => (error instanceof RemoteFailure ? error : new RemoteFailure({ tag: 'SchemaError', detail: error.message }))))

  return { invoke, subscribe }
})
