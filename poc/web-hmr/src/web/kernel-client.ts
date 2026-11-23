import type { OperationDef, StreamKind, UnaryKind } from '@maocode/kernel'
import { Cause, Context, Effect, Layer, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { decodeServerFrame, encodeFrame, type ServerFrame } from '../protocol.ts'

export class KernelRequestFailed extends Schema.TaggedError<KernelRequestFailed>()('KernelRequestFailed', {
  operation: Schema.String,
  tag: Schema.String,
  message: Schema.String,
}) {}

export const Connection = Schema.Struct({ connectionId: Schema.String, generation: Schema.Number })
export type Connection = typeof Connection.Type

type RequestFrame = Extract<ServerFrame, { readonly id: string }>

interface KernelClientShape {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, KernelRequestFailed>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I) => Stream.Stream<O, KernelRequestFailed>
  /** Which server connection and kernel generation this page talks to; a reconnect changes `connectionId`. */
  readonly connection: Stream.Stream<Connection>
}

export class KernelClient extends Context.Service<KernelClient, KernelClientShape>()('web-hmr/KernelClient') {}

const openSocket = (url: string) =>
  Effect.acquireRelease(
    Effect.callback<WebSocket, KernelRequestFailed>(resume => {
      const socket = new WebSocket(url)
      socket.addEventListener('open', () => resume(Effect.succeed(socket)), { once: true })
      socket.addEventListener(
        'error',
        () =>
          resume(
            Effect.fail(
              new KernelRequestFailed({
                operation: 'connect',
                tag: 'ConnectFailed',
                message: `start the dev server (pnpm run dev) and reload; ${url} refused the connection`,
              }),
            ),
          ),
        { once: true },
      )
    }),
    socket => Effect.sync(() => socket.close()),
  )

/** One WebSocket per page, multiplexing every kernel request by id. Provided to the Foldkit runtime as a resource. */
export const kernelClientLayer = (url: string) =>
  Layer.effect(
    KernelClient,
    Effect.gen(function* () {
      const socket = yield* openSocket(url)
      const connection = yield* SubscriptionRef.make<Connection>({ connectionId: '', generation: 0 })
      const pending = new Map<string, (frame: RequestFrame) => void>()
      let nextId = 0
      const send = (frame: Parameters<typeof encodeFrame>[0]) => socket.send(encodeFrame(frame))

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
      socket.addEventListener('message', event => {
        Effect.runFork(
          decodeServerFrame(event.data).pipe(
            Effect.flatMap(route),
            Effect.catch(error => Effect.logWarning('dropped an undecodable kernel frame', error.message)),
          ),
        )
      })

      const failure = (operation: string, frame: RequestFrame) =>
        new KernelRequestFailed({
          operation,
          tag: frame._tag === 'Failure' ? frame.tag : 'UnexpectedFrame',
          message: frame._tag === 'Failure' ? frame.message : frame._tag,
        })

      const invoke: KernelClientShape['invoke'] = (operation, input) =>
        Effect.gen(function* () {
          const encoded = yield* Schema.encodeUnknownEffect(operation.input)(input)
          const id = `r${++nextId}`
          const frame = yield* Effect.callback<RequestFrame>(resume => {
            pending.set(id, reply => resume(Effect.succeed(reply)))
            send({ _tag: 'Invoke', id, operation: operation.id, input: encoded })
            return Effect.sync(() => pending.delete(id))
          })
          pending.delete(id)
          if (frame._tag !== 'Result') return yield* failure(operation.id, frame)
          return yield* Schema.decodeUnknownEffect(operation.output)(frame.output)
        }).pipe(
          Effect.mapError(error =>
            error instanceof KernelRequestFailed ? error : new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message }),
          ),
        )

      const stream: KernelClientShape['stream'] = (operation, input) =>
        Stream.callback<unknown, KernelRequestFailed>(queue =>
          Effect.gen(function* () {
            const encoded = yield* Schema.encodeUnknownEffect(operation.input)(input).pipe(
              Effect.mapError(error => new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message })),
            )
            const id = `s${++nextId}`
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                pending.set(id, frame => {
                  if (frame._tag === 'Element') return Queue.offerUnsafe(queue, frame.output)
                  if (frame._tag === 'Complete') return Queue.endUnsafe(queue)
                  Queue.failCauseUnsafe(queue, Cause.fail(failure(operation.id, frame)))
                })
                send({ _tag: 'Subscribe', id, operation: operation.id, input: encoded })
              }),
              () =>
                Effect.sync(() => {
                  pending.delete(id)
                  if (socket.readyState === WebSocket.OPEN) send({ _tag: 'Unsubscribe', id })
                }),
            )
          }),
        ).pipe(
          Stream.mapEffect(output =>
            Schema.decodeUnknownEffect(operation.output)(output).pipe(
              Effect.mapError(error => new KernelRequestFailed({ operation: operation.id, tag: 'InvalidValue', message: error.message })),
            ),
          ),
        )

      return KernelClient.of({ invoke, stream, connection: SubscriptionRef.changes(connection) })
    }),
  )
