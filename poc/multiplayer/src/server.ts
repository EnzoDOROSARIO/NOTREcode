// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make takes the node:http server factory; no factory-free variant exists in @effect/platform-node 4.1.5
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import {
  type AnyOperation,
  CurrentInvocation,
  type Invocation,
  Kernel,
  type KernelShape,
  type OperationDef,
  type Participant,
  type StreamKind,
  type UnaryKind,
} from '@maocode/kernel'
import { Cause, Effect, FiberMap, Predicate, Schema, type Scope, Stream } from 'effect'
import { HttpServer, type HttpServerError, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import type { PresenceActor } from './presence.ts'
import { type ClientFrame, decodeClientFrame, encodeFrame, type ServerFrame } from './protocol.ts'

// oxlint-disable-next-line typescript/no-explicit-any -- operations arrive by id over the wire; their Schemas restore the types at the edges
type UnaryOperation = OperationDef<any, any, any, UnaryKind>
// oxlint-disable-next-line typescript/no-explicit-any -- same as above, for streaming kinds
type StreamOperation = OperationDef<any, any, any, StreamKind>

const isUnary = (operation: AnyOperation): operation is UnaryOperation => operation.kind === 'query' || operation.kind === 'mutation'
const isStream = (operation: AnyOperation): operation is StreamOperation => operation.kind === 'stream' || operation.kind === 'subscription'

export class RequestFailed extends Schema.TaggedError<RequestFailed>()('RequestFailed', { tag: Schema.String, detail: Schema.String }) {}

const toFailure = (error: unknown): RequestFailed => {
  if (error instanceof RequestFailed) return error
  const tag = Predicate.hasProperty(error, '_tag') && typeof error._tag === 'string' ? error._tag : 'UnknownError'
  const reason = Predicate.hasProperty(error, 'reason') && typeof error.reason === 'string' ? error.reason : undefined
  const message = error instanceof Error && error.message !== '' ? error.message : undefined
  return new RequestFailed({ tag, detail: reason ?? message ?? tag })
}

interface Request {
  readonly operation: string
  readonly input: unknown
  readonly correlationId: string
}

const invocationOf = (participant: Participant, request: Request): Invocation => ({ participant, scope: {}, correlationId: request.correlationId })

/** The generic bridge from wire values to kernel operations: decode input once with the operation Schema, encode output with it. */
const makeDispatcher = (kernel: KernelShape) => {
  const find = (id: string) =>
    Effect.flatMap(kernel.operations, operations => {
      const operation = operations.find(candidate => candidate.id === id)
      return operation
        ? Effect.succeed(operation)
        : Effect.fail(new RequestFailed({ tag: 'UnknownOperation', detail: `no operation ${id}; check the operation id against the installation's registry` }))
    })

  const invoke = (participant: Participant, request: Request): Effect.Effect<unknown, RequestFailed> =>
    Effect.gen(function* () {
      const operation = yield* find(request.operation)
      if (!isUnary(operation)) return yield* new RequestFailed({ tag: 'WrongKind', detail: `${operation.id} is a ${operation.kind}; subscribe to it instead` })
      const input = yield* Schema.decodeUnknownEffect(operation.input)(request.input)
      const output = yield* kernel.invoke(operation, input)
      return yield* Schema.encodeUnknownEffect(operation.output)(output)
    }).pipe(
      Effect.provideService(CurrentInvocation, invocationOf(participant, request)),
      Effect.mapError(toFailure),
      Effect.withSpan('operation invoke', { attributes: { operation: request.operation, participant: participant.id } }),
    )

  const stream = (participant: Participant, request: Request): Stream.Stream<unknown, RequestFailed> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const operation = yield* find(request.operation)
        if (!isStream(operation)) return yield* new RequestFailed({ tag: 'WrongKind', detail: `${operation.id} is a ${operation.kind}; invoke it instead` })
        const input = yield* Schema.decodeUnknownEffect(operation.input)(request.input)
        const encode = Schema.encodeUnknownEffect(operation.output)
        return kernel.stream(operation, input).pipe(Stream.mapEffect(output => encode(output)))
      }),
    ).pipe(
      // Provided on the whole stream: the kernel reads the invocation when the stream starts, not when it is built.
      Stream.provideService(CurrentInvocation, invocationOf(participant, request)),
      Stream.mapError(toFailure),
    )

  return { invoke, stream }
}

type Dispatcher = ReturnType<typeof makeDispatcher>

const isSocketClosed = (error: Socket.SocketError) => error.reason._tag === 'SocketCloseError'

const serveConnection = (options: {
  readonly socket: Socket.Socket
  readonly participant: Participant
  readonly connectionId: string
  readonly dispatcher: Dispatcher
  readonly presence: PresenceActor
}) =>
  Effect.gen(function* () {
    const { participant, dispatcher } = options
    const pull = yield* Socket.readerString(options.socket)
    const writer = yield* options.socket.writer
    // A frame for a peer that already left has nowhere to go; the closed socket ends this connection right after.
    const send = (frame: ServerFrame) =>
      writer.write(encodeFrame(frame)).pipe(Effect.catchTag('SocketError', error => Effect.logDebug('frame dropped on a closed connection', error.reason._tag)))
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        options.presence.send({ type: 'connected', connectionId: options.connectionId, participant: { id: participant.id, kind: participant.kind } }),
      ),
      () => Effect.sync(() => options.presence.send({ type: 'disconnected', connectionId: options.connectionId })),
    )
    // Closing the socket ends the read loop, which closes this scope and interrupts every open request and subscription.
    const running = yield* FiberMap.make<string>()
    const request = (frame: Extract<ClientFrame, { readonly operation: string }>): Request => ({
      operation: frame.operation,
      input: frame.input,
      correlationId: frame.correlationId ?? `${options.connectionId}:${frame.id}`,
    })
    const handle = (frame: ClientFrame) => {
      switch (frame._tag) {
        case 'Unsubscribe':
          return FiberMap.remove(running, frame.id)
        case 'Invoke':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher.invoke(participant, request(frame)).pipe(
              Effect.matchEffect({
                onSuccess: output => send({ _tag: 'Result', id: frame.id, output }),
                onFailure: error => send({ _tag: 'Failure', id: frame.id, error: { tag: error.tag, message: error.detail } }),
              }),
            ),
          )
        case 'Subscribe':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher.stream(participant, request(frame)).pipe(
              Stream.runForEach(output => send({ _tag: 'Element', id: frame.id, output })),
              Effect.matchEffect({
                onSuccess: () => send({ _tag: 'Complete', id: frame.id }),
                onFailure: error => send({ _tag: 'Failure', id: frame.id, error: { tag: error.tag, message: error.detail } }),
              }),
            ),
          )
      }
    }
    const receive = (raw: string) =>
      decodeClientFrame(raw).pipe(
        Effect.matchEffect({
          onSuccess: handle,
          onFailure: error => send({ _tag: 'Failure', id: 'protocol', error: { tag: 'InvalidFrame', message: error.message } }),
        }),
      )
    yield* pull.pipe(
      Effect.flatMap(frames => Effect.forEach(frames, receive, { discard: true })),
      Effect.forever,
      // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- a closed socket is how a connection ends normally
      Effect.catchIf(isSocketClosed, () => Effect.void),
    )
  }).pipe(Effect.scoped, Effect.withSpan('connection serve', { attributes: { participant: options.participant.id, connection: options.connectionId } }))

const bearer = (header: string | undefined): string | undefined => (header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined)

const respond = (status: number, body: unknown) => HttpServerResponse.jsonUnsafe(body, { status })

const RequestBody = Schema.fromJsonString(Schema.Unknown)

/** Webhooks and other HTTP-only participants call unary operations with `POST /invoke/<operation id>`. */
const serveHttp = (options: { readonly request: HttpServerRequest.HttpServerRequest; readonly participant: Participant; readonly dispatcher: Dispatcher }) =>
  Effect.gen(function* () {
    const { request } = options
    const operation = request.method === 'POST' && request.url.startsWith('/invoke/') ? request.url.slice('/invoke/'.length) : undefined
    if (!operation) return respond(404, { tag: 'NotFound', message: 'POST /invoke/<operation id> with a JSON body' })
    const correlationId = request.headers['x-correlation-id'] ?? `http:${crypto.randomUUID()}`
    const input = yield* Effect.flatMap(request.text, Schema.decodeUnknownEffect(RequestBody)).pipe(Effect.mapError(toFailure))
    const output = yield* options.dispatcher.invoke(options.participant, { operation, input, correlationId })
    return respond(200, output)
  }).pipe(
    Effect.catchTag('RequestFailed', failure => Effect.succeed(respond(400, { tag: failure.tag, message: failure.detail }))),
    Effect.catchCause(cause => Effect.succeed(respond(500, { tag: 'InternalError', message: Cause.pretty(cause) }))),
    Effect.withSpan('http invoke', { attributes: { participant: options.participant.id } }),
  )

export interface ServerOptions {
  /** Bearer token → participant. Tokens are the PoC's stand-in for real credentials. */
  readonly participants: ReadonlyMap<string, Participant>
  readonly presence: PresenceActor
  readonly port?: number
}

export interface RunningServer {
  readonly url: string
  readonly wsUrl: string
}

/** One installation server: kernel operations over WebSocket (all kinds) and HTTP (unary kinds). */
export const serve = Effect.fn('installation serve')(function* (
  options: ServerOptions,
): Effect.fn.Return<RunningServer, HttpServerError.ServeError, Kernel | Scope.Scope> {
  const dispatcher = makeDispatcher(yield* Kernel)
  let nextConnection = 0

  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const token = bearer(request.headers.authorization)
    const participant = token === undefined ? undefined : options.participants.get(token)
    // Refused before the upgrade, so a WebSocket client sees the 401 on its handshake.
    if (!participant) return respond(401, { tag: 'Unauthorized', message: 'send Authorization: Bearer <token>' })
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') return yield* serveHttp({ request, participant, dispatcher })
    const socket = yield* request.upgrade
    yield* serveConnection({ socket, participant, connectionId: `c${++nextConnection}`, dispatcher, presence: options.presence })
    return HttpServerResponse.empty()
  })

  // Without client tracking the lazily created WebSocketServer closes at once; with it, its release (registered at the first
  // upgrade, so it runs before the serve finalizer that closes upgraded sockets) waits for open connections forever.
  const server = yield* NodeHttpServer.make(createServer, { port: options.port ?? 0, host: '127.0.0.1', websocket: { clientTracking: false } })
  yield* server.serve(app)
  const url = HttpServer.formatAddress(server.address)
  return { url, wsUrl: url.replace(/^http/, 'ws') }
})
