import { CurrentInvocation, type Invocation, type KernelShape, OperationDenied, WireError, InvalidInput } from '@maocode/kernel'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeNodeHttpServer } from '@maocode/transport'
import {
  type FederatedParticipant,
  type SignedHostRecord,
  FederatedOperations,
  FederatedRequest,
  ResourceId,
  hostingImport,
  resourcesResolve,
  revocationsAccept,
} from './contracts.ts'
import { KeyIdentities, type KeyIdentity } from './identity.ts'
import { participantFromWire } from './participant.ts'
import type { FederationEvents } from './services.ts'
import {
  type RequestPayload,
  Redirect,
  SignedRequest,
  decodeSignedBundle,
  decodeSignedRevocation,
  encodeRequestPayload,
  encodeSignedBundle,
  encodeSignedRevocation,
  encodeStreamLine,
  movedLine,
  wireStatus,
} from './wire.ts'

const requestWindowMs = 60_000

const decodeSignedRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedRequest))
const decodeThreadInput = Schema.decodeUnknownOption(Schema.Struct({ thread: ResourceId }))
const encodeWireError = Schema.encodeSync(WireError)
const encodeRedirect = Schema.encodeSync(Redirect)

const utf8 = new TextEncoder()

const invalid = (error: Schema.SchemaError) =>
  new InvalidInput({
    operationId: 'federation',
    by: 'federation',
    message: error.message,
    hint: 'Send a signed federation request envelope; peers on another maocode version must upgrade to match.',
  })

const deny = (reason: string) =>
  new OperationDenied({
    operationId: 'federation',
    reason,
    by: 'federation',
    hint: 'Ask the resource owner for a capability (an invitation), accept it, and sign the request with that key.',
  })

const errorResponse = (error: WireError) => HttpServerResponse.jsonUnsafe(encodeWireError(error), { status: wireStatus(error) })

const redirectResponse = (host: SignedHostRecord) => HttpServerResponse.jsonUnsafe(encodeRedirect({ _tag: 'Redirect', host }), { status: 409 })

export interface FederationServeOptions {
  readonly kernel: KernelShape
  readonly identities: KeyIdentities['Service']
  readonly installation: KeyIdentity
  readonly events: FederationEvents['Service']
  /** How far a signed request's `issuedAt` may drift. Defaults to 60 seconds. */
  readonly requestWindowMs?: number | undefined
}

/**
 * The peer-facing HTTP app: three signed routes (`call`, `watch`) plus two owner-signed artifact routes (`import`,
 * `revoke`). It authenticates and allowlists before the kernel sees a request, then dispatches through
 * `invokeEncoded` / `streamEncoded`, so it holds no per-operation code.
 *
 * The bearer-token/WebSocket transport cannot express a per-request signature over the operation and its input, so
 * federation carries its own envelope; both apps can be mounted on one `HttpServer`.
 */
export const makeFederationApp = (
  options: FederationServeOptions,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest> => {
  const seenNonces = new Map<string, number>()
  const windowMs = options.requestWindowMs ?? requestWindowMs

  const invocationOf = (payload: { readonly participant: FederatedParticipant; readonly correlationId: string }, resource: string): Invocation => ({
    participant: participantFromWire(payload.participant),
    scope: { thread: resource },
    correlationId: payload.correlationId,
  })

  const authenticate = (body: string): Effect.Effect<{ readonly payload: RequestPayload; readonly resource: string }, WireError> =>
    Effect.gen(function* () {
      const signed = yield* decodeSignedRequest(body).pipe(Effect.mapError(invalid))
      const payload = signed.payload
      if (!(yield* options.identities.verify({ did: payload.participant.id, payload: encodeRequestPayload(payload), signature: signed.signature }))) {
        return yield* deny('the request signature does not match the participant key; sign with the participant key stored on your installation')
      }
      if (payload.audience !== options.installation.did) {
        return yield* deny('the request is addressed to another installation; re-resolve the owner-signed host record and retry')
      }
      const now = yield* Clock.currentTimeMillis
      if (Math.abs(now - payload.issuedAt) > windowMs) {
        return yield* deny('the request is outside the freshness window; check the clocks and resend')
      }
      for (const [nonce, at] of seenNonces) if (now - at > windowMs) seenNonces.delete(nonce)
      if (seenNonces.has(payload.nonce)) return yield* deny('the request nonce was already used; resend with a new nonce')
      seenNonces.set(payload.nonce, now)
      if (!FederatedOperations.includes(payload.operation)) {
        return yield* deny(`${payload.operation} is not federated; call it on its own installation`)
      }
      const input = decodeThreadInput(payload.input)
      if (Option.isNone(input)) {
        return yield* deny('a federated call must name an owner-keyed resource id (mao://…/thread/…), not a local thread id')
      }
      return { payload, resource: input.value.thread }
    })

  const remoteHost = (resource: string): Effect.Effect<Option.Option<SignedHostRecord>> =>
    options.kernel.invoke(resourcesResolve, { resource }).pipe(
      Effect.option,
      Effect.map(location => (Option.isSome(location) && location.value._tag === 'Remote' ? Option.some(location.value.host) : Option.none())),
    )

  const call = (body: string) =>
    Effect.gen(function* () {
      const { payload, resource } = yield* authenticate(body)
      const remote = yield* remoteHost(resource)
      if (Option.isSome(remote)) return redirectResponse(remote.value)
      const output = yield* options.kernel
        .invokeEncoded(payload.operation, payload.input)
        .pipe(
          Effect.provideService(CurrentInvocation, invocationOf(payload, resource)),
          Effect.provideService(FederatedRequest, { capability: payload.capability }),
        )
      return HttpServerResponse.jsonUnsafe(output)
    }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

  const watch = (body: string) =>
    Effect.gen(function* () {
      const { payload, resource } = yield* authenticate(body)
      const remote = yield* remoteHost(resource)
      if (Option.isSome(remote)) return redirectResponse(remote.value)
      const elements = options.kernel.streamEncoded(payload.operation, payload.input).pipe(
        Stream.map(output => encodeStreamLine({ _tag: 'Element', output })),
        // Errors after the headers travel in-band, as the last line, so the peer sees the typed error.
        Stream.catch(error => Stream.succeed(encodeStreamLine(error))),
        Stream.map(line => utf8.encode(`${line}\n`)),
        Stream.provideService(CurrentInvocation, invocationOf(payload, resource)),
        Stream.provideService(FederatedRequest, { capability: payload.capability }),
      )
      const moved = Stream.fromPubSub(options.events.moved).pipe(
        Stream.filter(record => record.record.resource === resource),
        Stream.take(1),
        Stream.map(record => utf8.encode(`${movedLine(record)}\n`)),
      )
      return HttpServerResponse.stream(Stream.merge(elements, moved, { haltStrategy: 'either' }), { contentType: 'application/x-ndjson' })
    }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

  const importBundle = (body: string) =>
    Effect.gen(function* () {
      const signed = yield* decodeSignedBundle(body).pipe(Effect.mapError(invalid))
      yield* options.kernel.invokeEncoded(hostingImport.id, encodeSignedBundle(signed))
      return HttpServerResponse.empty({ status: 204 })
    }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

  const acceptRevocation = (body: string) =>
    Effect.gen(function* () {
      const signed = yield* decodeSignedRevocation(body).pipe(Effect.mapError(invalid))
      yield* options.kernel.invokeEncoded(revocationsAccept.id, encodeSignedRevocation(signed))
      return HttpServerResponse.empty({ status: 204 })
    }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    yield* Effect.annotateCurrentSpan('path', request.url)
    const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
    if (request.method !== 'POST') return HttpServerResponse.jsonUnsafe({ error: 'POST only' }, { status: 405 })
    switch (request.url) {
      case '/federation/call':
        return yield* call(body)
      case '/federation/watch':
        return yield* watch(body)
      case '/federation/import':
        return yield* importBundle(body)
      case '/federation/revoke':
        return yield* acceptRevocation(body)
      default:
        return HttpServerResponse.jsonUnsafe(
          { error: 'unknown route; use /federation/call, /federation/watch, /federation/import or /federation/revoke' },
          { status: 404 },
        )
    }
  }).pipe(Effect.withSpan('federation serve'), Effect.interruptible)
}

export interface BindOptions {
  readonly port?: number | undefined
  readonly host?: string | undefined
}

/**
 * Binds the peer-facing port before the kernel exists, so plugins can sign host records with the real url, then serves
 * once `serve` gets the kernel. Closing the scope stops the server.
 */
export const bindFederationServer = Effect.fn('federation bind')(function* (options?: BindOptions) {
  const server = yield* makeNodeHttpServer({
    port: options?.port ?? 0,
    host: options?.host ?? '127.0.0.1',
    gracefulShutdownTimeout: 0,
  })
  const url = HttpServer.formatAddress(server.address)
  const serve = (config: FederationServeOptions) => server.serve(makeFederationApp(config))
  return { url, serve }
})

export type FederationServer = Effect.Success<ReturnType<typeof bindFederationServer>>
