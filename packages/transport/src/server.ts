import { type AnyOperation, CurrentInvocation, InvalidInput, type Invocation, Kernel, type KernelShape, WireError } from '@maocode/kernel'
import { Cause, Duration, Effect, FiberMap, Option, Schema, Stream } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { Authenticate, type Authenticated } from './authenticate.ts'
import { Unauthenticated } from './errors.ts'
import { ensureExposed, type Exposure } from './exposure.ts'
import { type ClientFrame, Cursor, decodeClientFrame, encodeServerFrame, type ServerFrame } from './protocol.ts'

export interface TransportOptions {
  /** Required: the operations this server serves. Everything else is denied. */
  readonly expose: Exposure
  /** How long a new WebSocket may stay silent before its `Hello`. Default 10 seconds. */
  readonly helloTimeout?: Duration.Input | undefined
  /** Answer `GET /health` with `{ status: 'ok' }` (no auth, no data). Off by default; the runtime's server profile turns it on. */
  readonly health?: boolean | undefined
}

/** Close code sent after `Rejected`, in the application range (4000–4999). */
const rejectedCloseCode = 4401

interface Dispatch {
  readonly kernel: KernelShape
  readonly exposure: Exposure
  readonly authenticated: Authenticated
}

interface Request {
  readonly operation: string
  readonly input: unknown
  readonly correlationId: string
}

const invocationOf = (dispatch: Dispatch, request: Request): Invocation => ({
  participant: dispatch.authenticated.participant,
  scope: dispatch.authenticated.scope,
  correlationId: request.correlationId,
})

const exposed = (dispatch: Dispatch, operationId: string) =>
  ensureExposed({ kernel: dispatch.kernel, exposure: dispatch.exposure, operationId, participant: dispatch.authenticated.participant })

const invalidResume = (operationId: string, step: 'decode' | 'encode', message: string) =>
  new InvalidInput({
    operationId,
    by: 'transport',
    message: `could not ${step} the input resumed at this cursor: ${message}`,
    hint: 'Restart the stream without a cursor; the cursor belongs to an older input shape.',
  })

/**
 * The encoded input a stream starts from. With a cursor and a kernel `resume` contract, the input is decoded with the
 * operation's JSON codec (the kernel's boundary), continued by `resume.from`, then encoded again for `streamEncoded`.
 * A cursor on an operation without a contract keeps the older shape: an object input with its `cursor` field set.
 */
const inputAt = (operation: AnyOperation, input: unknown, cursor: string | undefined): Effect.Effect<unknown, InvalidInput> => {
  if (cursor === undefined) return Effect.succeed(input)
  const resume = operation.resume
  if (resume === undefined)
    return Option.match(Cursor.withInput(input, cursor), {
      onNone: () => Effect.fail(cursorRejected(operation.id)),
      onSome: resumed => Effect.succeed(resumed),
    })
  const codec = Schema.toCodecJson(operation.input)
  return Schema.decodeUnknownEffect(codec)(input).pipe(
    Effect.mapError(error => invalidResume(operation.id, 'decode', error.message)),
    Effect.map(decoded => resume.from(decoded, cursor)),
    Effect.flatMap(resumed => Schema.encodeUnknownEffect(codec)(resumed).pipe(Effect.mapError(error => invalidResume(operation.id, 'encode', error.message)))),
  )
}

const invoke = (dispatch: Dispatch, request: Request) =>
  exposed(dispatch, request.operation).pipe(
    Effect.andThen(dispatch.kernel.invokeEncoded(request.operation, request.input)),
    Effect.provideService(CurrentInvocation, invocationOf(dispatch, request)),
    Effect.withSpan('operation invoke', { attributes: { operation: request.operation, participant: dispatch.authenticated.participant.id } }),
  )

// Provided on the whole stream: the kernel reads the invocation when the stream starts, not when it is built.
// Each element leaves with the cursor its operation declares (`resume.cursor`), else the one in its own field.
const stream = (dispatch: Dispatch, request: Request, cursor: string | undefined) =>
  Stream.fromEffect(
    exposed(dispatch, request.operation).pipe(
      Effect.andThen(dispatch.kernel.operation(request.operation)),
      Effect.flatMap((operation: AnyOperation) => Effect.map(inputAt(operation, request.input, cursor), input => ({ operation, input }))),
    ),
  ).pipe(
    Stream.flatMap(({ operation, input }) =>
      dispatch.kernel
        .streamEncoded(request.operation, input)
        .pipe(Stream.mapEffect(output => Effect.map(Cursor.ofElement(operation, output), elementCursor => ({ output, cursor: elementCursor })))),
    ),
    Stream.provideService(CurrentInvocation, invocationOf(dispatch, request)),
  )

const isSocketClosed = (error: Socket.SocketError) => error.reason._tag === 'SocketCloseError'

const protocolError = (error: Schema.SchemaError): ServerFrame => ({ _tag: 'ProtocolError', message: error.message })

const cursorRejected = (operationId: string) =>
  new InvalidInput({
    operationId,
    by: 'transport',
    message: `${operationId} takes no resume cursor: it must declare a kernel resume contract, or accept an object input with an optional cursor field`,
    hint: `Subscribe to ${operationId} without a cursor.`,
  })

const helloTimedOut = new Unauthenticated({ reason: 'no Hello frame in time; send Hello { token } as the first frame' })

const readHello = (frame: ClientFrame | undefined): Effect.Effect<string, Unauthenticated> =>
  frame?._tag === 'Hello'
    ? Effect.succeed(frame.token)
    : Effect.fail(new Unauthenticated({ reason: 'the first frame must be Hello { token }; nothing runs before it' }))

const serveConnection = (options: {
  readonly socket: Socket.Socket
  readonly connectionId: string
  readonly kernel: KernelShape
  readonly authenticate: Authenticate['Service']
  readonly exposure: Exposure
  readonly helloTimeout: Duration.Input
}) =>
  Effect.gen(function* () {
    const pull = yield* Socket.readerString(options.socket)
    const writer = yield* options.socket.writer
    // A frame for a peer that already left has nowhere to go; the closed socket ends this connection right after.
    const send = (frame: ServerFrame) =>
      writer
        .write(encodeServerFrame(frame))
        .pipe(Effect.catchTag('SocketError', error => Effect.logDebug('frame dropped on a closed connection', error.reason._tag)))

    const opening = yield* pull.pipe(
      Effect.timeoutOrElse({ duration: options.helloTimeout, orElse: () => Effect.fail(helloTimedOut) }),
      Effect.flatMap(([first, ...rest]) =>
        decodeClientFrame(first).pipe(
          Effect.mapError(error => new Unauthenticated({ reason: `undecodable first frame: ${error.message}` })),
          Effect.flatMap(readHello),
          Effect.flatMap(options.authenticate.authenticate),
          Effect.map(authenticated => ({ authenticated, rest })),
        ),
      ),
      Effect.catchTag('Unauthenticated', error =>
        send({ _tag: 'Rejected', reason: error.reason }).pipe(
          Effect.andThen(writer.write(new Socket.CloseEvent(rejectedCloseCode, 'unauthenticated'))),
          Effect.as(undefined),
        ),
      ),
    )
    if (!opening) return
    const authenticated = opening.authenticated
    const dispatch: Dispatch = { kernel: options.kernel, exposure: options.exposure, authenticated }
    yield* Effect.annotateCurrentSpan('participant', authenticated.participant.id)

    const welcome = yield* options.kernel.generation
    yield* send({ _tag: 'Welcome', participant: authenticated.participant, generation: welcome })
    yield* options.kernel.generations.pipe(
      Stream.filter(generation => generation.id > welcome.id),
      Stream.runForEach(generation => send({ _tag: 'Generation', generation })),
      Effect.forkScoped,
    )

    // Closing the socket ends the read loop, which closes this scope and interrupts every open request and stream.
    const running = yield* FiberMap.make<string>()
    const requestOf = (frame: Extract<ClientFrame, { readonly operation: string }>): Request => ({
      operation: frame.operation,
      input: frame.input,
      correlationId: frame.correlationId ?? `${options.connectionId}:${frame.id}`,
    })
    const fail = (id: string) => (error: WireError) => send({ _tag: 'Failure', id, error })
    const element =
      (id: string) =>
      ({ output, cursor }: { readonly output: unknown; readonly cursor: string | undefined }) =>
        send({ _tag: 'Element', id, output, cursor })
    const handle = (frame: ClientFrame) => {
      switch (frame._tag) {
        case 'Hello':
          return send({ _tag: 'ProtocolError', message: 'already authenticated; Hello is only valid as the first frame' })
        case 'Cancel':
          return FiberMap.remove(running, frame.id)
        case 'Invoke':
          return FiberMap.run(
            running,
            frame.id,
            invoke(dispatch, requestOf(frame)).pipe(
              Effect.matchEffect({ onSuccess: output => send({ _tag: 'Result', id: frame.id, output }), onFailure: fail(frame.id) }),
            ),
          )
        case 'Stream':
          return FiberMap.run(
            running,
            frame.id,
            stream(dispatch, requestOf(frame), frame.cursor).pipe(
              Stream.runForEach(element(frame.id)),
              Effect.matchEffect({ onSuccess: () => send({ _tag: 'Complete', id: frame.id }), onFailure: fail(frame.id) }),
            ),
          )
      }
    }
    const receive = (raw: string) => decodeClientFrame(raw).pipe(Effect.matchEffect({ onSuccess: handle, onFailure: error => send(protocolError(error)) }))
    yield* Effect.forEach(opening.rest, receive, { discard: true })
    yield* pull.pipe(
      Effect.flatMap(frames => Effect.forEach(frames, receive, { discard: true })),
      Effect.forever,
    )
  }).pipe(
    // A closed socket is how a connection ends normally.
    Effect.catchTag('SocketError', error => (isSocketClosed(error) ? Effect.void : Effect.fail(error))),
    Effect.scoped,
    Effect.withSpan('connection serve', { attributes: { connection: options.connectionId } }),
  )

/**
 * Serves the frame protocol on one socket that is already open, such as a decrypted relay channel or an in-memory pipe.
 * The same first-frame authentication, exposure and dispatch as a WebSocket upgrade; ends when the socket closes.
 */
export const serveSocket = Effect.fn('transport socket serve')(function* (options: {
  readonly socket: Socket.Socket
  readonly connectionId: string
  readonly expose: Exposure
  readonly helloTimeout?: Duration.Input | undefined
}) {
  const kernel = yield* Kernel
  const authenticate = yield* Authenticate
  yield* serveConnection({
    socket: options.socket,
    connectionId: options.connectionId,
    kernel,
    authenticate,
    exposure: options.expose,
    helloTimeout: options.helloTimeout ?? Duration.seconds(10),
  })
})

const encodeWireError = Schema.encodeSync(WireError)

const statusOf = (error: WireError): number => {
  switch (error._tag) {
    case 'OperationDenied':
    case 'ApprovalRequired':
      return 403
    case 'InvalidInput':
      return 400
    case 'ResolutionError':
      return 404
    case 'PlanDrift':
      return 409
    case 'OperationFailed':
      return 422
  }
}

const bearer = (header: string | undefined): string | undefined => (header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined)

const respond = (status: number, body: unknown) => HttpServerResponse.jsonUnsafe(body, { status })

const RequestBody = Schema.fromJsonString(Schema.Unknown)

const invokePrefix = '/invoke/'

/** Webhooks and other HTTP-only participants call unary operations with `POST /invoke/<operation id>` and a bearer token. */
const serveHttp = (options: {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly kernel: KernelShape
  readonly authenticate: Authenticate['Service']
  readonly exposure: Exposure
}) =>
  Effect.gen(function* () {
    const request = options.request
    const path = request.url.split('?')[0] ?? ''
    if (request.method !== 'POST' || !path.startsWith(invokePrefix)) {
      return respond(404, { _tag: 'NotFound', message: 'POST /invoke/<operation id> with a JSON body, or open a WebSocket' })
    }
    const operation = path.slice(invokePrefix.length)
    const token = bearer(request.headers.authorization)
    const authenticated = yield* token === undefined
      ? Effect.fail(new Unauthenticated({ reason: 'send Authorization: Bearer <token>' }))
      : options.authenticate.authenticate(token)
    const correlationId = request.headers['x-correlation-id'] ?? `http:${crypto.randomUUID()}`
    const input = yield* Effect.flatMap(request.text, Schema.decodeUnknownEffect(RequestBody)).pipe(
      Effect.mapError(
        error =>
          new InvalidInput({
            operationId: operation,
            by: 'transport',
            message: `the body must be JSON: ${error.message}`,
            hint: 'Send the operation input as a JSON request body.',
          }),
      ),
    )
    const output = yield* invoke({ kernel: options.kernel, exposure: options.exposure, authenticated }, { operation, input, correlationId })
    return respond(200, output)
  }).pipe(
    Effect.catchTag('Unauthenticated', error => Effect.succeed(respond(401, { _tag: 'Unauthenticated', reason: error.reason }))),
    Effect.catch(error => Effect.succeed(respond(statusOf(error), encodeWireError(error)))),
    Effect.catchCause(cause => Effect.succeed(respond(500, { _tag: 'InternalError', message: Cause.pretty(cause) }))),
    Effect.withSpan('http invoke'),
  )

/**
 * The transport as a platform-neutral HTTP app: WebSocket upgrades speak the frame protocol, `POST /invoke/<id>` runs
 * unary operations. Mount it on any `HttpServer`; `serve` binds it on Node.
 */
export const makeTransportApp = Effect.fn('transport app')(function* (options: TransportOptions) {
  const kernel = yield* Kernel
  const authenticate = yield* Authenticate
  const helloTimeout = options.helloTimeout ?? Duration.seconds(10)
  let nextConnection = 0
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = request.url.split('?')[0] ?? ''
    if (options.health === true && request.method === 'GET' && path === '/health') {
      return respond(200, { status: 'ok' })
    }
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') return yield* serveHttp({ request, kernel, authenticate, exposure: options.expose })
    const socket = yield* request.upgrade
    yield* serveConnection({ socket, connectionId: `c${++nextConnection}`, kernel, authenticate, exposure: options.expose, helloTimeout })
    return HttpServerResponse.empty()
  })
})
