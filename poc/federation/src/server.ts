// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make needs a node:http server factory; @effect/platform-node 4.1.5 exports no default
import { createServer } from 'node:http'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { CurrentInvocation, InvalidInput, type KernelShape, OperationDenied, WireError } from '@maocode/kernel'
import { Effect, Option, Schema, Stream } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { FederatedOperationId, FederatedRequest, hostingImport, ResourceId } from './contracts.ts'
import { type KeyIdentity, KeyIdentities } from './identity.ts'
import { type RequestPayload, RequestPayload as RequestPayloadSchema, SignedRequest, StreamLine, wireStatus } from './wire.ts'

const requestWindowMs = 60_000

const decodeSignedRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedRequest))
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const isFederated = Schema.is(FederatedOperationId)
const decodeScope = Schema.decodeUnknownOption(Schema.Struct({ resource: ResourceId }))
const encodePayload = Schema.encodeSync(RequestPayloadSchema)
const encodeWireError = Schema.encodeSync(WireError)
const encodeStreamLine = Schema.encodeSync(Schema.fromJsonString(StreamLine))

const invalid = (error: Schema.SchemaError) => new InvalidInput({ operationId: 'federation', by: 'federation', message: error.message })

const deny = (reason: string) => new OperationDenied({ operationId: 'federation', reason, by: 'federation' })

const utf8 = new TextEncoder()

const errorResponse = (error: WireError) => HttpServerResponse.jsonUnsafe(encodeWireError(error), { status: wireStatus(error) })

/**
 * Binds the port first so plugins can sign host records with the url, then serves once the kernel exists.
 * Everything a peer can do goes through the same kernel operations as local callers.
 */
export const bindServer = Effect.gen(function* () {
  const identities = yield* KeyIdentities
  const server = yield* NodeHttpServer.make(() => createServer(), { port: 0, host: '127.0.0.1', gracefulShutdownTimeout: 0 })
  const port = server.address._tag === 'UnixPathAddress' ? 0 : server.address.port

  const serve = (options: { readonly kernel: KernelShape; readonly installation: KeyIdentity }) => {
    const seenNonces = new Map<string, number>()

    const authenticate = (body: string) =>
      Effect.gen(function* () {
        const signed = yield* decodeSignedRequest(body).pipe(Effect.mapError(invalid))
        const payload = signed.payload
        if (!(yield* identities.verify({ did: payload.participant.id, payload: encodePayload(payload), signature: signed.signature }))) {
          return yield* deny('request signature does not match the participant key')
        }
        if (payload.audience !== options.installation.did) return yield* deny('request is addressed to another installation; re-resolve the host')
        const now = Date.now()
        if (Math.abs(now - payload.issuedAt) > requestWindowMs) return yield* deny('request is outside the freshness window; check the clock and resend')
        for (const [nonce, at] of seenNonces) if (now - at > requestWindowMs) seenNonces.delete(nonce)
        if (seenNonces.has(payload.nonce)) return yield* deny('request nonce was already used; resend with a new nonce')
        seenNonces.set(payload.nonce, now)
        if (!isFederated(payload.operation)) return yield* deny(`${payload.operation} is not federated; call it on its own installation`)
        return payload
      })

    const peer = (payload: RequestPayload) => ({
      invocation: {
        participant: payload.participant,
        scope: Option.match(decodeScope(payload.input), { onNone: () => ({}), onSome: input => ({ thread: input.resource }) }),
        correlationId: payload.correlationId,
      },
      request: { capability: payload.capability },
    })

    const call = (body: string) =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const as = peer(payload)
        const output = yield* options.kernel
          .invokeEncoded(payload.operation, payload.input)
          .pipe(Effect.provideService(CurrentInvocation, as.invocation), Effect.provideService(FederatedRequest, as.request))
        return HttpServerResponse.jsonUnsafe(output)
      }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

    const watch = (body: string) =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const as = peer(payload)
        const lines = options.kernel.streamEncoded(payload.operation, payload.input).pipe(
          Stream.map(output => encodeStreamLine({ _tag: 'Output', output })),
          // Errors after the headers travel in-band, as the last line, so the peer sees the typed error.
          Stream.catch(error => Stream.succeed(encodeStreamLine(error))),
          Stream.map(line => utf8.encode(`${line}\n`)),
          Stream.provideService(CurrentInvocation, as.invocation),
          Stream.provideService(FederatedRequest, as.request),
        )
        return HttpServerResponse.stream(lines, { contentType: 'application/x-ndjson' })
      }).pipe(Effect.catch(error => Effect.succeed(errorResponse(error))))

    // The bundle authenticates itself: hosting.import checks the owner key signed it.
    const importBundle = (body: string) =>
      decodeJson(body).pipe(
        Effect.mapError(invalid),
        Effect.flatMap(bundle => options.kernel.invokeEncoded(hostingImport.id, bundle)),
        Effect.as(HttpServerResponse.empty({ status: 204 })),
        Effect.catch(error => Effect.succeed(errorResponse(error))),
      )

    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      yield* Effect.annotateCurrentSpan('path', request.url)
      const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
      if (request.method !== 'POST') return HttpServerResponse.jsonUnsafe({ error: 'POST only' }, { status: 405 })
      if (request.url === '/federation/call') return yield* call(body)
      if (request.url === '/federation/watch') return yield* watch(body)
      if (request.url === '/federation/import') return yield* importBundle(body)
      return HttpServerResponse.jsonUnsafe({ error: 'unknown route; use /federation/call, /federation/watch or /federation/import' }, { status: 404 })
    }).pipe(Effect.withSpan('federation serve'), Effect.interruptible)

    return server.serve(route)
  }

  return { url: `http://127.0.0.1:${port}`, serve }
})
