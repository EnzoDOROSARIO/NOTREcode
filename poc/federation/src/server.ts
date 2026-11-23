// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make needs a node:http server factory; @effect/platform-node 4.1.5 exports no default
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { CurrentInvocation, InvalidInput, type Invocation, type KernelShape, OperationDenied } from '@maocode/kernel'
import { Deferred, Effect, Schema, Stream } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { FederatedRequest, hostingImport, messagesList, messagesSend, messagesWatch, SignedBundle } from './contracts.ts'
import { type KeyIdentity, KeyIdentities } from './identity.ts'
import { RequestPayload, SignedRequest, WatchLine, type WireError, WireError as WireErrorSchema, wireStatus } from './wire.ts'

const requestWindowMs = 60_000

const decodeSignedRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedRequest))
const decodeSignedBundle = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedBundle))
const encodePayload = Schema.encodeSync(RequestPayload)
const encodeWireError = Schema.encodeSync(WireErrorSchema)
const encodeWatchLine = Schema.encodeSync(Schema.fromJsonString(WatchLine))

const invalid = (error: Schema.SchemaError) => new InvalidInput({ operationId: 'federation', by: 'federation', message: error.message })

const deny = (reason: string) => new OperationDenied({ operationId: 'federation', reason, by: 'federation' })

const utf8 = new TextEncoder()

const errorResponse = (error: WireError) => HttpServerResponse.jsonUnsafe(encodeWireError(error), { status: wireStatus(error) })

/** Serves signed calls from other installations. Everything a peer can do goes through the same kernel operations as local callers. */
export const startServer = (options: {
  readonly kernel: Deferred.Deferred<KernelShape>
  readonly installation: KeyIdentity
  readonly identities: KeyIdentities['Service']
}) =>
  Effect.gen(function* () {
    const seenNonces = new Map<string, number>()

    const authenticate = (body: string) =>
      Effect.gen(function* () {
        const signed = yield* decodeSignedRequest(body).pipe(Effect.mapError(invalid))
        const payload = signed.payload
        if (!(yield* options.identities.verify({ did: payload.participant.id, payload: encodePayload(payload), signature: signed.signature }))) {
          return yield* deny('request signature does not match the participant key')
        }
        if (payload.audience !== options.installation.did) return yield* deny('request is addressed to another installation; re-resolve the host')
        const now = Date.now()
        if (Math.abs(now - payload.issuedAt) > requestWindowMs) return yield* deny('request is outside the freshness window; check the clock and resend')
        for (const [nonce, at] of seenNonces) if (now - at > requestWindowMs) seenNonces.delete(nonce)
        if (seenNonces.has(payload.nonce)) return yield* deny('request nonce was already used; resend with a new nonce')
        seenNonces.set(payload.nonce, now)
        return payload
      })

    const invocationOf = (payload: RequestPayload): Invocation => ({
      participant: payload.participant,
      scope: { thread: payload.call.input.resource },
      correlationId: payload.correlationId,
    })

    const asPeer =
      (payload: RequestPayload) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CurrentInvocation, invocationOf(payload)),
          Effect.provideService(FederatedRequest, { capability: payload.capability }),
        )

    const asPeerStream =
      (payload: RequestPayload) =>
      <A, E, R>(stream: Stream.Stream<A, E, R>) =>
        stream.pipe(
          Stream.provideService(CurrentInvocation, invocationOf(payload)),
          Stream.provideService(FederatedRequest, { capability: payload.capability }),
        )

    const call = (kernel: KernelShape, body: string) =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const request = payload.call
        const output =
          request._tag === 'messages.send'
            ? yield* kernel.invoke(messagesSend, request.input).pipe(asPeer(payload))
            : request._tag === 'messages.list'
              ? yield* kernel.invoke(messagesList, request.input).pipe(asPeer(payload))
              : yield* deny('messages.watch is served on /federation/watch')
        return HttpServerResponse.jsonUnsafe(output)
      }).pipe(Effect.catch((error: WireError) => Effect.succeed(errorResponse(error))))

    const watch = (kernel: KernelShape, body: string) =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const request = payload.call
        if (request._tag !== 'messages.watch') return yield* deny('only messages.watch is served here')
        const lines = kernel.stream(messagesWatch, request.input).pipe(
          Stream.map(message => encodeWatchLine({ _tag: 'Message', message })),
          // Errors after the headers travel in-band, as the last line, so the peer sees the typed error.
          Stream.catch((error: WireError) => Stream.succeed(encodeWatchLine(error))),
          Stream.map(line => utf8.encode(`${line}\n`)),
          asPeerStream(payload),
        )
        return HttpServerResponse.stream(lines, { contentType: 'application/x-ndjson' })
      }).pipe(Effect.catch((error: WireError) => Effect.succeed(errorResponse(error))))

    const importBundle = (kernel: KernelShape, body: string) =>
      decodeSignedBundle(body).pipe(
        Effect.mapError(invalid),
        // The bundle authenticates itself: hosting.import checks the owner key signed it.
        Effect.flatMap(bundle => kernel.invoke(hostingImport, bundle)),
        Effect.as(HttpServerResponse.empty({ status: 204 })),
        Effect.catch((error: WireError) => Effect.succeed(errorResponse(error))),
      )

    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      yield* Effect.annotateCurrentSpan('path', request.url)
      const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
      const kernel = yield* Deferred.await(options.kernel)
      if (request.method !== 'POST') return HttpServerResponse.jsonUnsafe({ error: 'POST only' }, { status: 405 })
      if (request.url === '/federation/call') return yield* call(kernel, body)
      if (request.url === '/federation/watch') return yield* watch(kernel, body)
      if (request.url === '/federation/import') return yield* importBundle(kernel, body)
      return HttpServerResponse.jsonUnsafe({ error: 'unknown route; use /federation/call, /federation/watch or /federation/import' }, { status: 404 })
    }).pipe(Effect.withSpan('federation serve'), Effect.interruptible)

    const server = yield* NodeHttpServer.make(() => createServer(), { port: 0, host: '127.0.0.1', gracefulShutdownTimeout: 0 })
    yield* server.serve(route)
    const port = server.address._tag === 'UnixPathAddress' ? 0 : server.address.port
    return { url: `http://127.0.0.1:${port}` }
  })
