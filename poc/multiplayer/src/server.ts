import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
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
import { Cause, Effect, FiberMap, FiberSet, Predicate, Queue, Schema, type Scope, Stream } from 'effect'
import { WebSocket, WebSocketServer } from 'ws'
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

const send = (socket: WebSocket, frame: ServerFrame) =>
  Effect.sync(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(encodeFrame(frame))
  })

const serveConnection = (options: {
  readonly socket: WebSocket
  readonly inbox: Queue.Queue<string, Cause.Done>
  readonly participant: Participant
  readonly connectionId: string
  readonly dispatcher: Dispatcher
  readonly presence: PresenceActor
}) =>
  Effect.gen(function* () {
    const { socket, participant, dispatcher } = options
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        options.presence.send({ type: 'connected', connectionId: options.connectionId, participant: { id: participant.id, kind: participant.kind } }),
      ),
      () => Effect.sync(() => options.presence.send({ type: 'disconnected', connectionId: options.connectionId })),
    )
    // Closing the socket ends the inbox, which closes this scope and interrupts every open request and subscription.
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
                onSuccess: output => send(socket, { _tag: 'Result', id: frame.id, output }),
                onFailure: error => send(socket, { _tag: 'Failure', id: frame.id, error: { tag: error.tag, message: error.detail } }),
              }),
            ),
          )
        case 'Subscribe':
          return FiberMap.run(
            running,
            frame.id,
            dispatcher.stream(participant, request(frame)).pipe(
              Stream.runForEach(output => send(socket, { _tag: 'Element', id: frame.id, output })),
              Effect.matchEffect({
                onSuccess: () => send(socket, { _tag: 'Complete', id: frame.id }),
                onFailure: error => send(socket, { _tag: 'Failure', id: frame.id, error: { tag: error.tag, message: error.detail } }),
              }),
            ),
          )
      }
    }
    yield* Stream.fromQueue(options.inbox).pipe(
      Stream.runForEach(raw =>
        decodeClientFrame(raw).pipe(
          Effect.matchEffect({
            onSuccess: handle,
            onFailure: error => send(socket, { _tag: 'Failure', id: 'protocol', error: { tag: 'InvalidFrame', message: error.message } }),
          }),
        ),
      ),
    )
  }).pipe(Effect.scoped, Effect.withSpan('connection serve', { attributes: { participant: options.participant.id, connection: options.connectionId } }))

const bearer = (header: string | undefined): string | undefined => (header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined)

const readBody = (request: IncomingMessage) =>
  Effect.callback<string>(resume => {
    const chunks: Array<Buffer> = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resume(Effect.succeed(Buffer.concat(chunks).toString('utf8'))))
  })

const respond = (response: ServerResponse, status: number, body: unknown) =>
  Effect.sync(() => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })

const RequestBody = Schema.fromJsonString(Schema.Unknown)

/** Webhooks and other HTTP-only participants call unary operations with `POST /invoke/<operation id>`. */
const serveHttp = (options: {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly participant: Participant
  readonly dispatcher: Dispatcher
}) =>
  Effect.gen(function* () {
    const { request, response } = options
    const operation = request.method === 'POST' && request.url?.startsWith('/invoke/') ? request.url.slice('/invoke/'.length) : undefined
    if (!operation) return yield* respond(response, 404, { tag: 'NotFound', message: 'POST /invoke/<operation id> with a JSON body' })
    const header = request.headers['x-correlation-id']
    const correlationId = typeof header === 'string' ? header : `http:${crypto.randomUUID()}`
    const input = yield* Effect.flatMap(readBody(request), Schema.decodeUnknownEffect(RequestBody)).pipe(Effect.mapError(toFailure))
    const output = yield* options.dispatcher.invoke(options.participant, { operation, input, correlationId })
    yield* respond(response, 200, output)
  }).pipe(
    Effect.catchTag('RequestFailed', failure => respond(options.response, 400, { tag: failure.tag, message: failure.detail })),
    Effect.catchCause(cause => respond(options.response, 500, { tag: 'InternalError', message: Cause.pretty(cause) })),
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
export const serve = Effect.fn('installation serve')(function* (options: ServerOptions): Effect.fn.Return<RunningServer, never, Kernel | Scope.Scope> {
  const dispatcher = makeDispatcher(yield* Kernel)
  const runFork = yield* FiberSet.makeRuntime<never>()
  const authenticate = (header: string | undefined) => {
    const token = bearer(header)
    return token === undefined ? undefined : options.participants.get(token)
  }
  let nextConnection = 0

  const http = createServer((request, response) => {
    const participant = authenticate(request.headers.authorization)
    if (!participant) {
      response
        .writeHead(401, { 'content-type': 'application/json' })
        .end(JSON.stringify({ tag: 'Unauthorized', message: 'send Authorization: Bearer <token>' }))
      return
    }
    runFork(serveHttp({ request, response, participant, dispatcher }))
  })
  const sockets = new WebSocketServer({ noServer: true })
  http.on('upgrade', (request, socket, head) => {
    const participant = authenticate(request.headers.authorization)
    if (!participant) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, websocket => {
      // Listeners attach synchronously so frames sent right after the handshake are never lost.
      const inbox = Effect.runSync(Queue.unbounded<string, Cause.Done>())
      websocket.on('message', data => Queue.offerUnsafe(inbox, data.toString()))
      websocket.on('close', () => Queue.endUnsafe(inbox))
      runFork(serveConnection({ socket: websocket, inbox, participant, connectionId: `c${++nextConnection}`, dispatcher, presence: options.presence }))
    })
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
  return { url: `http://127.0.0.1:${address.port}`, wsUrl: `ws://127.0.0.1:${address.port}` }
})
