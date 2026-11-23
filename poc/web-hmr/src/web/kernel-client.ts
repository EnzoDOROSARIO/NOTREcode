import type { OperationDef, StreamKind, UnaryKind, WireError } from '@maocode/kernel'
import { Cause, Context, Deferred, Effect, Layer, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { Socket } from 'effect/socket'
import { type ClientFrame, decodeServerFrame, encodeClientFrame, type ServerFrame } from '../protocol.ts'

export class KernelRequestFailed extends Schema.TaggedError<KernelRequestFailed>()('KernelRequestFailed', {
  operation: Schema.String,
  tag: Schema.String,
  message: Schema.String,
}) {}

export const Connection = Schema.Struct({ connectionId: Schema.String, generation: Schema.Number })
export type Connection = typeof Connection.Type

type RequestFrame = Extract<ServerFrame, { readonly id: string }>

const detailOf = (error: WireError): string => {
  switch (error._tag) {
    case 'OperationDenied':
    case 'ApprovalRequired':
      return error.reason
    case 'ResolutionError':
    case 'InvalidInput':
      return error.message
    case 'PlanDrift':
      return `behavior changed since ${error.expected}; reload the page`
    case 'OperationFailed':
      return JSON.stringify(error.error)
  }
}

interface KernelClientShape {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, KernelRequestFailed>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I) => Stream.Stream<O, KernelRequestFailed>
  /** Which server connection and kernel generation this page talks to; a reconnect changes `connectionId`. */
  readonly connection: Stream.Stream<Connection>
}

export class KernelClient extends Context.Service<KernelClient, KernelClientShape>()('web-hmr/KernelClient') {}

/**
 * One WebSocket per page, multiplexing every kernel request by id. Provided to the Foldkit runtime as a resource;
 * the entry provides the `Socket.WebSocketConstructor` (the browser's).
 */
export const kernelClientLayer = (url: string) =>
  Layer.effect(
    KernelClient,
    Effect.gen(function* () {
      const socket = yield* Socket.makeWebSocket(url)
      // Acquiring the reader opens the connection, so a dev server that is not running fails the layer.
      const pull = yield* Socket.readerString(socket).pipe(
        Effect.mapError(
          () =>
            new KernelRequestFailed({
              operation: 'connect',
              tag: 'ConnectFailed',
              message: `start the dev server (pnpm run dev) and reload; ${url} refused the connection`,
            }),
        ),
      )
      const writer = yield* socket.writer
      const connection = yield* SubscriptionRef.make<Connection>({ connectionId: '', generation: 0 })
      const pending = new Map<string, (frame: RequestFrame) => void>()
      let nextId = 0
      const send = (frame: ClientFrame) =>
        writer
          .write(encodeClientFrame(frame))
          .pipe(Effect.mapError(error => new KernelRequestFailed({ operation: 'send', tag: 'Disconnected', message: `${error.message}; reload the page` })))

      const route = (frame: ServerFrame) => {
        switch (frame._tag) {
          case 'Welcome':
            return SubscriptionRef.update(connection, current => ({ ...current, connectionId: frame.connectionId }))
          case 'Generation':
            return SubscriptionRef.update(connection, current => ({ ...current, generation: frame.id }))
          default:
            return Effect.sync(() => pending.get(frame.id)?.(frame))
        }
      }
      yield* pull.pipe(
        Effect.flatMap(frames =>
          Effect.forEach(
            frames,
            raw =>
              decodeServerFrame(raw).pipe(
                Effect.flatMap(route),
                Effect.catch(error => Effect.logWarning('dropped an undecodable kernel frame', error.message)),
              ),
            { discard: true },
          ),
        ),
        Effect.forever,
        Effect.catch(error => Effect.logWarning('kernel connection closed; reload the page to reconnect', error.message)),
        Effect.forkScoped,
      )

      const failure = (operation: string, frame: RequestFrame) =>
        new KernelRequestFailed({
          operation,
          tag: frame._tag === 'Failure' ? frame.error._tag : 'UnexpectedFrame',
          message: frame._tag === 'Failure' ? detailOf(frame.error) : frame._tag,
        })

      const invoke: KernelClientShape['invoke'] = (operation, input) =>
        Effect.gen(function* () {
          const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input)
          const id = `r${++nextId}`
          const reply = yield* Deferred.make<RequestFrame>()
          pending.set(id, frame => Deferred.doneUnsafe(reply, Effect.succeed(frame)))
          const frame = yield* send({ _tag: 'Invoke', id, operation: operation.id, input: encoded }).pipe(
            Effect.andThen(Deferred.await(reply)),
            Effect.ensuring(Effect.sync(() => pending.delete(id))),
          )
          if (frame._tag !== 'Result') return yield* failure(operation.id, frame)
          return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(frame.output)
        }).pipe(
          Effect.mapError(error =>
            error instanceof KernelRequestFailed ? error : new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message }),
          ),
        )

      const stream: KernelClientShape['stream'] = (operation, input) =>
        Stream.callback<unknown, KernelRequestFailed>(queue =>
          Effect.gen(function* () {
            const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(
              Effect.mapError(error => new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message })),
            )
            const id = `s${++nextId}`
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                pending.set(id, frame => {
                  if (frame._tag === 'Element') return Queue.offerUnsafe(queue, frame.output)
                  if (frame._tag === 'Complete') return Queue.endUnsafe(queue)
                  Queue.failCauseUnsafe(queue, Cause.fail(failure(operation.id, frame)))
                }),
              ).pipe(Effect.andThen(send({ _tag: 'Subscribe', id, operation: operation.id, input: encoded }))),
              () =>
                Effect.sync(() => pending.delete(id)).pipe(
                  Effect.andThen(send({ _tag: 'Unsubscribe', id })),
                  // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a closed socket has no subscription left to cancel
                  Effect.catchTag('KernelRequestFailed', () => Effect.void),
                ),
            )
          }),
        ).pipe(
          Stream.mapEffect(output =>
            Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(output).pipe(
              Effect.mapError(error => new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message })),
            ),
          ),
        )

      return KernelClient.of({ invoke, stream, connection: SubscriptionRef.changes(connection) })
    }),
  )
