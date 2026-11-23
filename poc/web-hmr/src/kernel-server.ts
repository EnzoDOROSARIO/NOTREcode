import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type AnyOperation, CurrentInvocation, type KernelShape, localParticipant, type OperationDef, type StreamKind, type UnaryKind } from '@maocode/kernel'
import { Cause, Effect, FiberMap, FiberSet, Predicate, Queue, Ref, Schema, Stream } from 'effect'
import { WebSocket, WebSocketServer } from 'ws'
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

const send = (socket: WebSocket, frame: ServerFrame) =>
  Effect.sync(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(encodeFrame(frame))
  })

const serveConnection = (options: {
  readonly socket: WebSocket
  readonly inbox: Queue.Queue<string, Cause.Done>
  readonly connectionId: string
  readonly kernel: KernelShape
  readonly dispatcher: ReturnType<typeof makeDispatcher>
}) =>
  Effect.gen(function* () {
    const { socket, dispatcher } = options
    yield* send(socket, { _tag: 'Welcome', connectionId: options.connectionId })
    yield* options.kernel.generations.pipe(
      Stream.runForEach(info => send(socket, { _tag: 'Generation', id: info.id, plugins: info.plugins.map(plugin => plugin.id) })),
      Effect.forkScoped,
    )
    // Closing the socket ends the inbox, which closes this scope and interrupts every open request and subscription.
    const running = yield* FiberMap.make<string>()
    const fail = (id: string) => (error: RequestFailed) => send(socket, { _tag: 'Failure', id, tag: error.tag, message: error.detail })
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
              .pipe(Effect.matchEffect({ onSuccess: output => send(socket, { _tag: 'Result', id: frame.id, output }), onFailure: fail(frame.id) })),
          )
        case 'Subscribe':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher.stream(frame).pipe(
              Stream.runForEach(output => send(socket, { _tag: 'Element', id: frame.id, output })),
              Effect.matchEffect({ onSuccess: () => send(socket, { _tag: 'Complete', id: frame.id }), onFailure: fail(frame.id) }),
            ),
          )
      }
    }
    yield* Stream.fromQueue(options.inbox).pipe(
      Stream.runForEach(raw =>
        decodeClientFrame(raw).pipe(
          Effect.matchEffect({
            onSuccess: handle,
            onFailure: error => send(socket, { _tag: 'Failure', id: 'protocol', tag: 'InvalidFrame', message: error.message }),
          }),
        ),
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
  const runFork = yield* FiberSet.makeRuntime<never>()
  const opened = yield* Ref.make(0)
  const http = createServer((request, response) => {
    if (request.url !== '/stats') return response.writeHead(426).end('connect with a WebSocket, or GET /stats')
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ connectionsOpened: Effect.runSync(Ref.get(opened)) }))
  })
  const sockets = new WebSocketServer({ server: http })
  sockets.on('connection', socket => {
    // Listeners attach synchronously so frames sent right after the handshake are never lost.
    const inbox = Effect.runSync(Queue.unbounded<string, Cause.Done>())
    socket.on('message', data => Queue.offerUnsafe(inbox, data.toString()))
    socket.on('close', () => Queue.endUnsafe(inbox))
    const connectionId = `c${Effect.runSync(Ref.updateAndGet(opened, count => count + 1))}`
    runFork(serveConnection({ socket, inbox, connectionId, kernel: options.kernel, dispatcher }))
  })
  const address = yield* Effect.acquireRelease(
    Effect.callback<AddressInfo>(resume => {
      http.listen(options.port ?? 0, '127.0.0.1', () => {
        const bound = http.address()
        if (bound !== null && typeof bound === 'object') resume(Effect.succeed(bound))
      })
    }),
    () =>
      Effect.callback<void>(resume => {
        for (const client of sockets.clients) client.terminate()
        sockets.close()
        http.close(() => resume(Effect.void))
        http.closeAllConnections()
      }),
  )
  return { wsUrl: `ws://127.0.0.1:${address.port}` }
})
