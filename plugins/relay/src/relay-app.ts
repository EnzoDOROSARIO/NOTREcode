import { Cause, Effect, Option, Queue } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from './channel.ts'
import { defaultRelayLimits, makeRelayHub, Rendezvous, type RelayHub, type RelayLimits, type RelayPeer } from './hub.ts'

/** Frames queued for one slow peer before the relay drops it instead of buffering more. */
const peerOutbox = 1_024

/**
 * A normal end, which nobody needs to hear about: the relay closed the peer (an interruption), or the outbox ended with
 * `Cause.Done`, which is how `peer.close` finishes the writer.
 */
const endedNormally = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) || cause.reasons.every(reason => Cause.isFailReason(reason) && Cause.isDone(reason.error))

/**
 * What the peer's writer does with the cause that ended it. A normal end stays quiet; anything else is a peer whose
 * frames stopped leaving, which the hub would otherwise keep queueing to as if it were reachable.
 */
const logUnlessNormalEnd =
  (what: string) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    endedNormally(cause) ? Effect.void : Effect.logWarning(what, cause)

/** A `RelayPeer` over an Effect socket: sends go through a bounded outbox drained by one writer fiber. */
const peerOf = Effect.fn('relay peer')(function* (socket: Socket.Socket) {
  const writer = yield* socket.writer
  const outbox = yield* Queue.bounded<string | Socket.CloseEvent, Cause.Done>(peerOutbox)
  yield* Queue.take(outbox).pipe(
    Effect.flatMap(item => writer.write(item)),
    Effect.forever,
    Effect.catchCause(logUnlessNormalEnd('the relay peer writer stopped; its frames no longer leave')),
    Effect.forkScoped,
  )

  const peer: RelayPeer = {
    send: text => {
      if (!Queue.offerUnsafe(outbox, text)) Queue.offerUnsafe(outbox, new Socket.CloseEvent(4108, 'peer too slow'))
    },
    close: (code, reason) => {
      Queue.offerUnsafe(outbox, new Socket.CloseEvent(code, reason))
      Queue.endUnsafe(outbox)
    },
  }
  return peer
})

const isClosed = (error: Socket.SocketError) => error.reason._tag === 'SocketCloseError'

export interface RelayAppOptions {
  readonly limits?: RelayLimits | undefined
  /** Sees every frame the relay forwards, as the relay sees it. Tests use it to prove the relay holds only ciphertext. */
  readonly tap?: ((frame: { readonly from: 'host' | 'client'; readonly text: string }) => void) | undefined
}

/**
 * The relay as an HTTP app: `GET /health`, and WebSocket upgrades on `/v1/rendezvous/<id>?role=host|client`. Mount it on
 * any `HttpServer`; `serveRelay` (`@notrecode/relay/node`) binds it on Node. The Durable Object entry drives the same hub.
 */
export const makeRelayApp = (options: RelayAppOptions = {}) => {
  const hub: RelayHub = makeRelayHub(options.limits ?? defaultRelayLimits)
  const opened = { host: 0, client: 0 }
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = request.url.split('?')[0] ?? ''
    if (request.method === 'GET' && path === '/health') return HttpServerResponse.jsonUnsafe({ status: 'ok' })
    const route = Rendezvous.parsePath(request.url)
    if (route === undefined)
      return HttpServerResponse.jsonUnsafe({ _tag: 'NotFound', message: 'open a WebSocket on /v1/rendezvous/<id>?role=client' }, { status: 404 })
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') return HttpServerResponse.jsonUnsafe({ _tag: 'UpgradeRequired' }, { status: 426 })
    const socket = yield* request.upgrade
    const peer = yield* peerOf(socket)
    const connection = route.role === 'host' ? Option.some(yield* hub.connectHost(route.rendezvous, peer)) : yield* hub.connectClient(route.rendezvous, peer)
    if (Option.isNone(connection)) return HttpServerResponse.empty()
    opened[route.role] += 1
    const pull = yield* Socket.readerString(socket)
    yield* pull.pipe(
      Effect.flatMap(frames =>
        Effect.forEach(
          frames,
          text => {
            options.tap?.({ from: route.role, text })
            return connection.value.receive(text)
          },
          { discard: true },
        ),
      ),
      Effect.forever,
      Effect.ensuring(connection.value.closed),
    )

    return HttpServerResponse.empty()
  }).pipe(
    Effect.catchTag('SocketError', error => (isClosed(error) ? Effect.succeed(HttpServerResponse.empty()) : Effect.fail(error))),
    Effect.scoped,
    Effect.provide(relayCryptoLayer),
    Effect.withSpan('relay connection serve'),
  )
  /** WebSockets the relay accepted since it started, per role: a client one per device session or peer channel. */
  const connections = Effect.sync(() => ({ host: opened.host, client: opened.client }))
  return { app, hub, connections }
}
