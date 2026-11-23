// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make takes the node:http server factory; no factory-free variant exists in @effect/platform-node 4.1.5
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { CurrentInvocation, InvalidInput, type KernelShape, localParticipant, type WireError } from '@maocode/kernel'
import { Effect, FiberMap, Ref, type Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { type ClientFrame, decodeClientFrame, encodeServerFrame, type ServerFrame } from './protocol.ts'

const invalidFrame = (error: Schema.SchemaError) => new InvalidInput({ operationId: 'protocol', by: 'transport', message: error.message })

const serveConnection = (options: { readonly socket: Socket.Socket; readonly connectionId: string; readonly kernel: KernelShape }) =>
  Effect.gen(function* () {
    const kernel = options.kernel
    const pull = yield* Socket.readerString(options.socket)
    const writer = yield* options.socket.writer
    // A frame for a peer that already left has nowhere to go; the closed socket ends this connection right after.
    const send = (frame: ServerFrame) =>
      writer
        .write(encodeServerFrame(frame))
        .pipe(Effect.catchTag('SocketError', error => Effect.logDebug('frame dropped on a closed connection', error.reason._tag)))
    yield* send({ _tag: 'Welcome', connectionId: options.connectionId })
    yield* kernel.generations.pipe(
      Stream.runForEach(info => send({ _tag: 'Generation', id: info.id, plugins: info.plugins.map(plugin => plugin.id) })),
      Effect.forkScoped,
    )
    // Closing the socket ends the read loop, which closes this scope and interrupts every open request and subscription.
    const running = yield* FiberMap.make<string>()
    const fail = (id: string) => (error: WireError) => send({ _tag: 'Failure', id, error })
    const handle = (frame: ClientFrame) => {
      switch (frame._tag) {
        case 'Unsubscribe':
          return FiberMap.remove(running, frame.id)
        case 'Invoke':
          return FiberMap.run(
            running,
            frame.id,
            kernel
              .invokeEncoded(frame.operation, frame.input)
              .pipe(
                Effect.withSpan('operation invoke', { attributes: { operation: frame.operation } }),
                Effect.matchEffect({ onSuccess: output => send({ _tag: 'Result', id: frame.id, output }), onFailure: fail(frame.id) }),
              ),
          )
        case 'Subscribe':
          return FiberMap.run(
            running,
            frame.id,
            kernel.streamEncoded(frame.operation, frame.input).pipe(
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
          onFailure: error => send({ _tag: 'Failure', id: 'protocol', error: invalidFrame(error) }),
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
  const opened = yield* Ref.make(0)
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.headers.upgrade?.toLowerCase() === 'websocket') {
      const socket = yield* request.upgrade
      const connectionId = `c${yield* Ref.updateAndGet(opened, count => count + 1)}`
      yield* serveConnection({ socket, connectionId, kernel: options.kernel })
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
