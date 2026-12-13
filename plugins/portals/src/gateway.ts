import { type Participant } from '@notrecode/kernel/invocation'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Cause, Context, Effect, Exit, Layer, Option, Ref, Scope } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { HttpClient } from 'effect/http'
import { Socket } from 'effect/socket'
import { PortalBrowser, PortalBrowserResponses } from './browser.ts'
import { PortalRefused } from './contracts.ts'
import { forwardPortal } from './forward.ts'
import type { PortalWsAnswer } from './mux.ts'
import type { PortalWsFrame } from './wire.ts'

/**
 * The browser gateway `notre serve` runs: one listener per open portal, on its own port (a distinct origin from the
 * served UI), where a ticket is exchanged for an `HttpOnly` cookie and every request after it is forwarded to the
 * owner's `127.0.0.1:<port>` in process.
 *
 * Tickets live in this process's memory (hashed, single use, 60 s): the gateway listener and the plugin that mints the
 * ticket are the same runtime generation, so a SQLite table would add a round trip without adding a caller. A CLI
 * process that minted one would open a listener that dies with the command, which is why `portals.ticket` refuses
 * outside the server profile.
 */

/** How long a ticket stays redeemable: long enough for a click, short enough that a copied URL is not a way in. */
const ticketTtlMillis = 60_000

const codeFor = (error: PortalRefused): number => {
  switch (error.reason) {
    case 'expired':
    case 'closed':
      return 410
    case 'not-listening':
      return 502
    default:
      return 403
  }
}

const refusalOf = (error: PortalRefused) =>
  PortalBrowserResponses.refusal({ status: codeFor(error), title: 'The portal refused this browser', reason: error.message, hint: error.hint })

/**
 * The portal moved while this request was in flight: the old port is gone and the new one is not answering yet. A viewer
 * reads that the portal is between ports, never that its app broke, and that a reload is the whole fix.
 */
const betweenPorts = (epoch: string) =>
  PortalBrowserResponses.refusal({
    status: 503,
    title: 'The portal moved to another port',
    reason: `the service behind this portal is on the move (epoch ${epoch === '' ? 'none' : epoch}) and is not answering yet`,
    hint: 'Reload this page in a moment: the portal keeps its address, its lifetime and your access, so nothing else needs to change.',
  })

/** The header that carries the move epoch to the app, so a worker from an earlier move refuses the request. */
const epochHeader = 'x-notre-portal-epoch'

/** The cookie one portal's own origin sets: `notre_portal_<id>`, so two gateways on one host never read each other's. */
const cookieNameOf = (portal: string) => `notre_portal_${portal}`

interface Session {
  readonly portal: string
  readonly participant: Participant
}

interface Ticket {
  readonly portal: string
  readonly participant: Participant
  readonly expiresAt: number
}

export interface PortalGatewayOptions {
  /** What each listener binds: `127.0.0.1` unless the served host is a real address. */
  readonly bindHost: string
  /** What a ticket URL names: the host a browser on the viewer's machine can resolve. */
  readonly urlHost: string
  readonly client: HttpClient.HttpClient
  readonly socket: Socket.WebSocketConstructor['Service']
  /**
   * The one access check, as the cookie's participant: where the portal forwards now — the port and the move epoch the
   * service there was restored under — or why not.
   */
  readonly connect: (viewer: Participant, portal: string) => Effect.Effect<{ readonly port: number; readonly epoch: string }, PortalRefused>
  readonly now: Effect.Effect<number>
}

export interface PortalGatewayShape {
  /** A single-use `/__notre_portal/enter?t=…` URL, opening that portal's listener on first use. */
  readonly ticketUrl: (request: { readonly portal: string; readonly participant: Participant }) => Effect.Effect<string, PortalRefused>
  /** Ends a portal's listener and forgets its browser sessions: called when the portal closes. */
  readonly close: (portal: string) => Effect.Effect<void>
}

interface Listener {
  readonly origin: string
  readonly scope: Scope.Closeable
  readonly sessions: Ref.Ref<Map<string, Session>>
}

const maxTickets = 1_000

/** A fresh 32-byte secret, kept only as its hash: the browser holds the value, this process holds the digest. */
const secretToken = Effect.fn('secret token')(function* (options: {
  readonly random: SecureRandom.SecureRandom['Service']
  readonly digest: Digest.Digest['Service']
}) {
  const value = Base64Url.encode(yield* options.random.randomBytes(32))

  return { value, hash: yield* options.digest.digestHex(Digest.sha256, new TextEncoder().encode(value)) }
})

export const makePortalGateway = (options: PortalGatewayOptions): Effect.Effect<PortalGatewayShape, never, Scope.Scope> =>
  Effect.gen(function* () {
    const crypto = yield* Layer.build(Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto))
    const digest = Context.get(crypto, Digest.Digest)
    const random = Context.get(crypto, SecureRandom.SecureRandom)
    const tickets = yield* Ref.make(new Map<string, Ticket>())
    const listeners = yield* Ref.make(new Map<string, Listener>())

    const hashOf = (value: string) => digest.digestHex(Digest.sha256, new TextEncoder().encode(value))

    const rememberTicket = (hash: string, ticket: Ticket) =>
      Effect.gen(function* () {
        const next = new Map((yield* Ref.get(tickets)).set(hash, ticket))
        if (next.size > maxTickets) {
          const oldest = next.keys().next()
          if (!oldest.done) next.delete(oldest.value)
        }
        yield* Ref.set(tickets, next)
      })

    /** Consumes one ticket: a second use, a wrong portal or an expired one all answer `None`. */
    const redeem = (hash: string, portal: string) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(tickets)
        const ticket = current.get(hash)
        if (ticket === undefined) return Option.none<Session>()
        const next = new Map(current)
        next.delete(hash)
        yield* Ref.set(tickets, next)
        if (ticket.portal !== portal) return Option.none<Session>()
        if (ticket.expiresAt <= (yield* options.now)) return Option.none<Session>()

        return Option.some({ portal: ticket.portal, participant: ticket.participant })
      })

    /** Pumps one owner-side WebSocket between the browser socket and the local app, then closes it. */
    const pump = <E>(socket: Socket.Socket, answer: PortalWsAnswer<E>) =>
      Effect.gen(function* () {
        const reader = yield* socket.reader
        const writer = yield* socket.writer
        const toApp = Effect.gen(function* () {
          for (;;) {
            const frames = yield* reader.pull
            for (const frame of frames) {
              const mapped: PortalWsFrame =
                frame instanceof Socket.CloseEvent
                  ? { _tag: 'Close', code: frame.code, reason: frame.reason ?? '' }
                  : typeof frame === 'string'
                    ? { _tag: 'Text', text: frame }
                    : { _tag: 'Binary', bytes: frame }
              yield* answer.send(mapped)
              if (frame instanceof Socket.CloseEvent) return
            }
          }
        })
        const toBrowser = Effect.gen(function* () {
          for (;;) {
            for (const frame of yield* answer.receive) {
              yield* writer.write(frame._tag === 'Close' ? new Socket.CloseEvent(frame.code, frame.reason) : frame._tag === 'Text' ? frame.text : frame.bytes)
              if (frame._tag === 'Close') return
            }
          }
        })
        // Either direction ending is a normal end of this WebSocket; the reason is logged for the next bug report.
        yield* Effect.raceFirst(toApp, toBrowser).pipe(Effect.catchCause(cause => Effect.logDebug('portal browser socket closed', Cause.pretty(cause))))
        yield* writer
          .write(new Socket.CloseEvent(1000, 'portal closed'))
          .pipe(Effect.catchCause(cause => Effect.logDebug('portal browser close frame not sent', Cause.pretty(cause))))
      })

    const forwardOptions = (request: { readonly port: number; readonly origin: string; readonly viewer: string }) => ({
      client: options.client,
      port: request.port,
      origin: request.origin,
      viewer: request.viewer,
    })

    /** One forwarded exchange as the session's participant, WebSocket upgrades included. */
    const forward = (request: HttpServerRequest.HttpServerRequest, session: Session, origin: string) =>
      Effect.gen(function* () {
        const checked = yield* Effect.result(options.connect(session.participant, session.portal))
        if (checked._tag === 'Failure') return refusalOf(checked.failure)
        const route = checked.success
        const forward_ = forwardOptions({ port: route.port, origin, viewer: session.participant.kind })
        // Every forwarded request names the move epoch it was sent under: the app there is fenced to its own epoch.
        const forwarded = { ...PortalBrowser.requestOf(request), headers: { ...PortalBrowser.headersOf(request), [epochHeader]: route.epoch } }
        if (request.headers.upgrade?.toLowerCase() !== 'websocket') {
          const answer = yield* Effect.result(
            forwardPortal(forward_)({ ...forwarded, body: request.stream }).pipe(Effect.provideService(Socket.WebSocketConstructor, options.socket)),
          )
          if (answer._tag === 'Failure') {
            // Between a move's two ports: the route changed under this request, so say so instead of blaming the app.
            const latest = yield* Effect.result(options.connect(session.participant, session.portal))
            if (latest._tag === 'Success' && latest.success.epoch !== route.epoch) return betweenPorts(latest.success.epoch)
            return PortalBrowserResponses.refusal({
              status: 502,
              title: 'The portal is not reachable',
              reason: answer.failure.message,
              hint: answer.failure.hint,
            })
          }
          const answered = answer.success
          if (answered._tag === 'Ws') return HttpServerResponse.empty({ status: 502 })
          return PortalBrowserResponses.of({ head: { status: answered.status, headers: answered.headers }, body: answered.body })
        }
        // The upstream socket lives exactly as long as this pump: the scope closes it when either side is done.
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const answer = yield* Effect.result(
              forwardPortal(forward_)({ ...forwarded, body: request.stream }).pipe(Effect.provideService(Socket.WebSocketConstructor, options.socket)),
            )
            if (answer._tag === 'Failure') {
              const latest = yield* Effect.result(options.connect(session.participant, session.portal))
              if (latest._tag === 'Success' && latest.success.epoch !== route.epoch) return betweenPorts(latest.success.epoch)
              return PortalBrowserResponses.refusal({
                status: 502,
                title: 'The portal is not reachable',
                reason: answer.failure.message,
                hint: answer.failure.hint,
              })
            }
            if (answer.success._tag === 'Http')
              return PortalBrowserResponses.of({ head: { status: answer.success.status, headers: answer.success.headers }, body: answer.success.body })
            const socket = yield* request.upgrade
            yield* pump(socket, answer.success)

            return HttpServerResponse.empty()
          }),
        )
      })

    /** The listener's app: the ticket exchange, then the forwarded exchange as the cookie's participant. */
    const app = (portal: string, sessions: Ref.Ref<Map<string, Session>>, origin: string) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = request.url.split('?')[0] ?? ''
        const query = request.url.includes('?') ? new URLSearchParams(request.url.slice(request.url.indexOf('?') + 1)) : new URLSearchParams()

        if (path === '/__notre_portal/enter') {
          const ticket = query.get('t')
          if (ticket === null || ticket.length === 0)
            return PortalBrowserResponses.refusal({
              status: 401,
              title: 'This portal needs a fresh link',
              reason: 'the page was opened without a ticket',
              hint: 'Open the portal from the thread again: `notre portals ticket <id>` prints a one-use URL.',
            })
          const redeemed = yield* redeem(yield* hashOf(ticket), portal)
          if (Option.isNone(redeemed))
            return PortalBrowserResponses.refusal({
              status: 401,
              title: 'This portal link is spent or expired',
              reason: 'a ticket works once, for 60 seconds, and only for the portal it was minted for',
              hint: 'Open the portal from the thread again to get a fresh link.',
            })
          const session = yield* secretToken({ random, digest })
          yield* Ref.update(sessions, current => new Map(current).set(session.hash, redeemed.value))
          const redirected = HttpServerResponse.redirect('/', { status: 302 })
          return yield* HttpServerResponse.setCookie(redirected, cookieNameOf(portal), session.value, {
            httpOnly: true,
            sameSite: 'lax',
            path: '/',
            maxAge: '8 hours',
          }).pipe(Effect.orDie)
        }

        const value = request.cookies[cookieNameOf(portal)]
        if (value === undefined || value.length === 0)
          return PortalBrowserResponses.refusal({
            status: 401,
            title: 'This portal needs a fresh link',
            reason: 'the browser holds no portal cookie for it',
            hint: 'Open the portal from the thread again and follow the one-use URL in this browser: `notre portals ticket <id>` prints one, or ask the portal’s owner to open it again.',
          })
        const session = (yield* Ref.get(sessions)).get(yield* hashOf(value))
        if (session === undefined)
          return PortalBrowserResponses.refusal({
            status: 401,
            title: 'The portal session ended',
            reason: 'the portal was closed or this process restarted',
            hint: 'Open the portal from the thread again to get a fresh link.',
          })
        return yield* forward(request, session, origin)
      })

    const ensureListener = (portal: string) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(listeners)
        const existing = current.get(portal)
        if (existing !== undefined) return existing
        const sessions = yield* Ref.make(new Map<string, Session>())
        const scope = yield* Scope.make()
        const bound = yield* Effect.gen(function* () {
          const server = yield* makeNodeHttpServer({ port: 0, host: options.bindHost, websocket: { clientTracking: false } })
          const port = Number(new URL(HttpServer.formatAddress(server.address)).port)
          const origin = PortalBrowser.originOf(options.urlHost, port)
          yield* server.serve(app(portal, sessions, origin))

          return origin
        }).pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
          Effect.mapError(
            error =>
              new PortalRefused({
                reason: 'invalid',
                message: `the portal gateway could not listen on ${options.bindHost}: ${String(error)}`,
                hint: 'Check that the gateway host accepts a loopback listener, then open the portal again.',
              }),
          ),
        )
        const listener: Listener = { origin: bound, scope, sessions }
        yield* Ref.update(listeners, map => new Map(map).set(portal, listener))

        return listener
      }).pipe(Effect.withSpan('portal gateway open'))

    return {
      ticketUrl: request =>
        Effect.gen(function* () {
          const listener = yield* ensureListener(request.portal)
          const minted = yield* secretToken({ random, digest })
          yield* rememberTicket(minted.hash, {
            portal: request.portal,
            participant: request.participant,
            expiresAt: (yield* options.now) + ticketTtlMillis,
          })

          return `${listener.origin}/__notre_portal/enter?t=${minted.value}`
        }),
      close: portal =>
        Effect.gen(function* () {
          const current = yield* Ref.get(listeners)
          const listener = current.get(portal)
          if (listener === undefined) return
          yield* Ref.update(listeners, map => {
            const next = new Map(map)
            next.delete(portal)
            return next
          })
          yield* Scope.close(listener.scope, Exit.void)
        }),
    } satisfies PortalGatewayShape
  })
