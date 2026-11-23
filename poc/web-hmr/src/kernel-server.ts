// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make takes the node:http server factory; no factory-free variant exists in @effect/platform-node 4.1.5
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { type AnyOperation, CurrentInvocation, type KernelShape, localParticipant, type OperationDef, type StreamKind, type UnaryKind } from '@maocode/kernel'
import { Effect, FiberMap, Predicate, Ref, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { type ClientFrame, decodeClientFrame, encodeFrame, type ServerFrame } from './protocol.ts'

// oxlint-disable-next-line typescript/no-explicit-any -- operations arrive by id over the wire; their Schemas restore the types at the edges
type UnaryOperation = OperationDef<any, any, any, UnaryKind>
// oxlint-disable-next-line typescript/no-explicit-any -- same as above, for streaming kinds
type StreamOperation = OperationDef<any, any, any, StreamKind>

const isUnary = (operation: AnyOperation): operation is UnaryOperation => operation.kind === 'query' || operation.kind === 'mutation'
const isStream = (operation: AnyOperation): operation is StreamOperation => operation.kind === 'stream' || operation.kind === 'subscription'

class RequestFailed extends Schema.TaggedError<RequestFailed>()('RequestFailed', { tag: Schema.String, detail: Schema.String }) {}

const toFailure = (error: unknown): RequestFailed => {
  if (error instanceof RequestFailed) return error
  const tag = Predicate.hasProperty(error, '_tag') && typeof error._tag === 'string' ? error._tag : 'UnknownError'
  return new RequestFailed({ tag, detail: error instanceof Error && error.message !== '' ? error.message : tag })
}

/** Wire values to kernel operations: decode input once with the operation Schema, encode output with it. */
const makeDispatcher = (kernel: KernelShape) => {
  const find = (id: string) =>
    Effect.flatMap(kernel.operations, operations => {
      const operation = operations.find(candidate => candidate.id === id)
      return operation
        ? Effect.succeed(operation)
        : Effect.fail(new RequestFailed({ tag: 'UnknownOperation', detail: `no operation ${id}; check the operation id` }))
    })

  const invoke = (frame: { readonly operation: string; readonly input: unknown }): Effect.Effect<unknown, RequestFailed> =>
    Effect.gen(function* () {
      const operation = yield* find(frame.operation)
      if (!isUnary(operation)) return yield* new RequestFailed({ tag: 'WrongKind', detail: `${operation.id} is a ${operation.kind}; subscribe to it instead` })
      const input = yield* Schema.decodeUnknownEffect(operation.input)(frame.input)
      const output = yield* kernel.invoke(operation, input)
      return yield* Schema.encodeUnknownEffect(operation.output)(output)
    }).pipe(Effect.mapError(toFailure), Effect.withSpan('operation invoke', { attributes: { operation: frame.operation } }))

  const stream = (frame: { readonly operation: string; readonly input: unknown }): Stream.Stream<unknown, RequestFailed> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const operation = yield* find(frame.operation)
        if (!isStream(operation)) return yield* new RequestFailed({ tag: 'WrongKind', detail: `${operation.id} is a ${operation.kind}; invoke it instead` })
        const input = yield* Schema.decodeUnknownEffect(operation.input)(frame.input)
        const encode = Schema.encodeUnknownEffect(operation.output)
        return kernel.stream(operation, input).pipe(Stream.mapEffect(output => encode(output)))
      }),
    ).pipe(Stream.mapError(toFailure))

  return { invoke, stream }
}

const serveConnection = (options: {
  readonly socket: Socket.Socket
  readonly connectionId: string
  readonly kernel: KernelShape
  readonly dispatcher: ReturnType<typeof makeDispatcher>
}) =>
  Effect.gen(function* () {
    const { dispatcher } = options
    const pull = yield* Socket.readerString(options.socket)
    const writer = yield* options.socket.writer
    // A frame for a peer that already left has nowhere to go; the closed socket ends this connection right after.
    const send = (frame: ServerFrame) =>
      writer.write(encodeFrame(frame)).pipe(Effect.catchTag('SocketError', error => Effect.logDebug('frame dropped on a closed connection', error.reason._tag)))
    yield* send({ _tag: 'Welcome', connectionId: options.connectionId })
    yield* options.kernel.generations.pipe(
      Stream.runForEach(info => send({ _tag: 'Generation', id: info.id, plugins: info.plugins.map(plugin => plugin.id) })),
      Effect.forkScoped,
    )
    // Closing the socket ends the read loop, which closes this scope and interrupts every open request and subscription.
    const running = yield* FiberMap.make<string>()
    const fail = (id: string) => (error: RequestFailed) => send({ _tag: 'Failure', id, tag: error.tag, message: error.detail })
    const handle = (frame: ClientFrame) => {
      switch (frame._tag) {
        case 'Unsubscribe':
          return FiberMap.remove(running, frame.id)
        case 'Invoke':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher
              .invoke(frame)
              .pipe(Effect.matchEffect({ onSuccess: output => send({ _tag: 'Result', id: frame.id, output }), onFailure: fail(frame.id) })),
          )
        case 'Subscribe':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher.stream(frame).pipe(
              Stream.runForEach(output => send({ _tag: 'Element', id: frame.id, output })),
              Effect.matchEffect({ onSuccess: () => send({ _tag: 'Complete', id: frame.id }), onFailure: fail(frame.id) }),
            ),
          )
      }
    }
    const receive = (raw: string) =>
      decodeClientFrame(raw).pipe(
        Effect.matchEffect({
          onSuccess: handle,
          onFailure: error => send({ _tag: 'Failure', id: 'protocol', tag: 'InvalidFrame', message: error.message }),
        }),
      )
    yield* pull.pipe(
      Effect.flatMap(frames => Effect.forEach(frames, receive, { discard: true })),
      Effect.forever,
      // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a closed socket is how a connection ends normally
      Effect.catchIf(
        error => error.reason._tag === 'SocketCloseError',
        () => Effect.void,
      ),
    )
  }).pipe(
    Effect.scoped,
    Effect.provideService(CurrentInvocation, { participant: localParticipant, scope: {}, correlationId: options.connectionId }),
    Effect.withSpan('connection serve', { attributes: { connection: options.connectionId } }),
  )

/** Kernel operations over WebSocket, plus `GET /stats` (connections accepted; a reconnecting client increments it). Loopback only, no authentication. */
export const serveKernel = Effect.fn('kernel serve')(function* (options: { readonly kernel: KernelShape; readonly port?: number }) {
  const dispatcher = makeDispatcher(options.kernel)
  const opened = yield* Ref.make(0)
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.headers.upgrade?.toLowerCase() === 'websocket') {
      const socket = yield* request.upgrade
      const connectionId = `c${yield* Ref.updateAndGet(opened, count => count + 1)}`
      yield* serveConnection({ socket, connectionId, kernel: options.kernel, dispatcher })
      return HttpServerResponse.empty()
    }
    if (request.url !== '/stats') return HttpServerResponse.text('connect with a WebSocket, or GET /stats', { status: 426 })
    return HttpServerResponse.jsonUnsafe({ connectionsOpened: yield* Ref.get(opened) })
  })
  // Without client tracking the lazily created WebSocketServer closes at once; with it, its release (registered at the first
  // upgrade, so it runs before the serve finalizer that closes upgraded sockets) waits for open connections forever.
  const server = yield* NodeHttpServer.make(createServer, { port: options.port ?? 0, host: '127.0.0.1', websocket: { clientTracking: false } })
  yield* server.serve(app)
  return { wsUrl: HttpServer.formatAddress(server.address).replace(/^http/, 'ws') }
})
