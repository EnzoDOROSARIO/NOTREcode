import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { InvalidInput, type KernelShape, OperationDenied, withInvocation } from '@maocode/kernel'
import { Deferred, Effect, Fiber, Schema, Stream } from 'effect'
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

const readBody = (request: IncomingMessage) =>
  Effect.callback<string>(resume => {
    const chunks: Array<Buffer> = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resume(Effect.succeed(Buffer.concat(chunks).toString('utf8'))))
  })

/** Serves signed calls from other installations. Everything a peer can do goes through the same kernel operations as local callers. */
export const startServer = (options: { readonly kernel: Deferred.Deferred<KernelShape>; readonly installation: KeyIdentity }) =>
  Effect.gen(function* () {
    const seenNonces = new Map<string, number>()

    const authenticate = (body: string) =>
      Effect.gen(function* () {
        const signed = yield* decodeSignedRequest(body).pipe(Effect.mapError(invalid))
        const payload = signed.payload
        if (!KeyIdentities.verify({ did: payload.participant.id, payload: encodePayload(payload), signature: signed.signature })) {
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

    const asPeer =
      (payload: RequestPayload) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          withInvocation({
            participant: payload.participant,
            scope: { thread: payload.call.input.resource },
            correlationId: payload.correlationId,
          }),
          Effect.provideService(FederatedRequest, { capability: payload.capability }),
        )

    const call = (kernel: KernelShape, body: string): Effect.Effect<{ readonly status: number; readonly json: unknown }> =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const request = payload.call
        const output =
          request._tag === 'messages.send'
            ? yield* kernel.invoke(messagesSend, request.input).pipe(asPeer(payload))
            : request._tag === 'messages.list'
              ? yield* kernel.invoke(messagesList, request.input).pipe(asPeer(payload))
              : yield* deny('messages.watch is served on /federation/watch')
        return { status: 200, json: output }
      }).pipe(Effect.catch((error: WireError) => Effect.succeed({ status: wireStatus(error), json: encodeWireError(error) })))

    const watch = (kernel: KernelShape, body: string, response: ServerResponse) =>
      Effect.gen(function* () {
        const payload = yield* authenticate(body)
        const request = payload.call
        if (request._tag !== 'messages.watch') return yield* deny('only messages.watch is served here')
        response.writeHead(200, { 'content-type': 'application/x-ndjson' })
        response.flushHeaders()
        yield* kernel.stream(messagesWatch, request.input).pipe(
          Stream.map(message => encodeWatchLine({ _tag: 'Message', message })),
          // Errors after the headers travel in-band, as the last line, so the peer sees the typed error.
          Stream.catch((error: WireError) => Stream.succeed(encodeWatchLine(error))),
          Stream.runForEach(line => Effect.sync(() => response.write(`${line}\n`))),
          asPeer(payload),
        )
        response.end()
      }).pipe(
        Effect.catch((error: WireError) =>
          Effect.sync(() => {
            response.writeHead(wireStatus(error), { 'content-type': 'application/json' }).end(JSON.stringify(encodeWireError(error)))
          }),
        ),
      )

    const importBundle = (kernel: KernelShape, body: string) =>
      decodeSignedBundle(body).pipe(
        Effect.mapError(invalid),
        // The bundle authenticates itself: hosting.import checks the owner key signed it.
        Effect.flatMap(bundle => kernel.invoke(hostingImport, bundle)),
        Effect.as({ status: 204, json: undefined }),
        Effect.catch((error: WireError) => Effect.succeed({ status: wireStatus(error), json: encodeWireError(error) })),
      )

    const reply = (response: ServerResponse, result: { readonly status: number; readonly json: unknown }) =>
      Effect.sync(() => {
        if (result.json === undefined) return void response.writeHead(result.status).end()
        response.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.json))
      })

    const route = (request: IncomingMessage, response: ServerResponse) =>
      Effect.gen(function* () {
        const body = yield* readBody(request)
        const kernel = yield* Deferred.await(options.kernel)
        if (request.method !== 'POST') return yield* reply(response, { status: 405, json: { error: 'POST only' } })
        if (request.url === '/federation/call') return yield* Effect.flatMap(call(kernel, body), result => reply(response, result))
        if (request.url === '/federation/watch') return yield* watch(kernel, body, response)
        if (request.url === '/federation/import') return yield* Effect.flatMap(importBundle(kernel, body), result => reply(response, result))
        return yield* reply(response, { status: 404, json: { error: 'unknown route; use /federation/call, /federation/watch or /federation/import' } })
      }).pipe(Effect.withSpan('federation serve', { attributes: { path: request.url ?? '' } }))

    const server = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>(resume => {
        const created = createServer((request, response) => {
          const fiber = Effect.runFork(route(request, response))
          response.on('close', () => Effect.runFork(Fiber.interrupt(fiber)))
        })
        created.listen(0, '127.0.0.1', () => resume(Effect.succeed(created)))
      }),
      created =>
        Effect.callback<void>(resume => {
          created.closeAllConnections()
          created.close(() => resume(Effect.void))
        }),
    )
    const address: AddressInfo | string | null = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    return { url: `http://127.0.0.1:${port}` }
  })
