import { Effect, Schema, Stream, type Scope } from 'effect'
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse, HttpBody, HttpMethod } from 'effect/http'
import { Socket } from 'effect/socket'
import type { PortalAnswer, PortalHttpAnswer, PortalRequest, PortalWsAnswer } from './mux.ts'
import type { PortalWsFrame } from './wire.ts'

/**
 * The proxy rules every portal carrier shares: the local app must see a normal request from `127.0.0.1:<port>` whatever
 * the viewer's origin is, and notrecode's own credentials must never reach it. Viewers reach the portal from a distinct
 * origin (`<id>.portal.localhost` or the gateway), so a cookie set by the harness must not be replayed to the app.
 */

export interface PortalForwardOptions {
  readonly client: HttpClient.HttpClient
  /** The owner's local port; the host is always `127.0.0.1`, never a caller-chosen one. */
  readonly port: number
  /** The origin the viewer's browser used, such as `http://ptl_ab12.portal.localhost:5151`. */
  readonly origin: string
  /** The viewer's participant kind (`human`, `agent`, `device`…), never its id. */
  readonly viewer: string
}

/** What the forwarder could not do, with the recovery path the viewer sees in the portal page. */
export class PortalForwardRefused extends Schema.TaggedError<PortalForwardRefused>()('PortalForwardRefused', {
  reason: Schema.Literals(['unreachable', 'failed']),
  message: Schema.String,
  hint: Schema.String,
}) {}

const formatMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message
  return 'the local app did not answer'
}

const refusal = (options: PortalForwardOptions, reason: PortalForwardRefused['reason'], message: string) =>
  new PortalForwardRefused({
    reason,
    message,
    hint: `Start the app on 127.0.0.1:${options.port} and open the portal again from the thread.`,
  })

const httpRefusal = (options: PortalForwardOptions) => (error: HttpClientError.HttpClientError) =>
  refusal(options, error.reason._tag === 'TransportError' ? 'unreachable' : 'failed', formatMessage(error))

const socketRefusal = (options: PortalForwardOptions) => (error: Socket.SocketError) =>
  refusal(options, error.reason._tag === 'SocketOpenError' ? 'unreachable' : 'failed', formatMessage(error))

/** Headers that describe one hop, or that the mux re-frames; none of them may travel to the local app or back. */
const hopByHop = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const lowerHeaders = (headers: Readonly<Record<string, string>>) => {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = value
  return out
}

/** notrecode's own cookies (`notre_portal_…` and the rest of the `notre_` family) never reach the local app. */
const withoutNotreCookies = (cookie: string | undefined) => {
  if (cookie === undefined) return undefined
  const kept = cookie
    .split(';')
    .map(part => part.trim())
    .filter(part => part.length > 0 && !(part.split('=')[0]?.trim().toLowerCase().startsWith('notre_') ?? false))
  return kept.length === 0 ? undefined : kept.join('; ')
}

const requestHeaders = (options: PortalForwardOptions, request: PortalRequest) => {
  const incoming = lowerHeaders(request.headers)
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (hopByHop.has(name) || name === 'host' || name === 'content-length' || name === 'accept-encoding' || name === 'authorization' || name === 'cookie')
      continue
    forwarded[name] = value
  }
  const cookie = withoutNotreCookies(incoming.cookie)
  if (cookie !== undefined) forwarded.cookie = cookie
  forwarded['accept-encoding'] = 'identity'
  forwarded.host = `127.0.0.1:${options.port}`
  forwarded['x-forwarded-host'] = incoming.host ?? new URL(options.origin).host
  forwarded['x-forwarded-proto'] = new URL(options.origin).protocol.replace(':', '')
  forwarded['x-notre-portal-viewer'] = options.viewer
  return forwarded
}

/** A `Location` a browser can parse, or nothing when it is a relative path. */
const parseUrl = (text: string) => {
  try {
    return new URL(text)
  } catch {
    return undefined
  }
}

/** An absolute `Location` pointing at the owner's loopback port points at the portal origin for the viewer instead. */
const rewriteLocation = (location: string, options: PortalForwardOptions) => {
  const url = parseUrl(location)
  if (url === undefined) return location
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return location
  if (url.port !== String(options.port)) return location
  return `${options.origin.replace(/\/+$/, '')}${url.pathname}${url.search}`
}

const responseHeaders = (options: PortalForwardOptions, response: HttpClientResponse.HttpClientResponse) => {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(response.headers)) {
    const key = name.toLowerCase()
    // The mux re-frames the body, so its length and the transport's encoding no longer describe it.
    if (hopByHop.has(key) || key === 'content-length' || key === 'content-encoding') continue
    out[key] = key === 'location' ? rewriteLocation(value, options) : value
  }
  return out
}

/** One HTTP exchange through the owner's local port. Redirects are not followed: the viewer's browser must see them. */
const forwardHttp =
  (options: PortalForwardOptions) =>
  (request: PortalRequest): Effect.Effect<PortalHttpAnswer<PortalForwardRefused>, PortalForwardRefused> =>
    Effect.gen(function* () {
      const method = request.method.toUpperCase()
      if (!HttpMethod.isHttpMethod(method)) return yield* Effect.fail(refusal(options, 'failed', `unsupported HTTP method ${request.method}`))
      // The body first: `setBody` writes its own content-type, and the browser's forwarded one must win.
      let outgoing = HttpClientRequest.make(method)(`http://127.0.0.1:${options.port}${request.path}`)
      if (HttpMethod.hasBody(method)) outgoing = HttpClientRequest.setBody(outgoing, HttpBody.stream(request.body))
      outgoing = HttpClientRequest.setHeaders(outgoing, requestHeaders(options, request))
      const response = yield* options.client.execute(outgoing).pipe(Effect.mapError(httpRefusal(options)))

      return {
        _tag: 'Http',
        status: response.status,
        headers: responseHeaders(options, response),
        body: response.stream.pipe(Stream.mapError(httpRefusal(options))),
      }
    })

/** One frame the local WebSocket delivered: text stays text, binary stays binary. */
const frameOf = (chunk: Uint8Array | string): PortalWsFrame => (typeof chunk === 'string' ? { _tag: 'Text', text: chunk } : { _tag: 'Binary', bytes: chunk })

/** One WebSocket upgrade through the owner's local port, frames kept text or binary as the app sent them. */
const forwardUpgrade =
  (options: PortalForwardOptions) =>
  (request: PortalRequest): Effect.Effect<PortalWsAnswer<PortalForwardRefused>, PortalForwardRefused, Socket.WebSocketConstructor | Scope.Scope> =>
    Effect.gen(function* () {
      const protocols = request.protocols.filter(protocol => protocol.length > 0)
      const socket = yield* Socket.makeWebSocket(`ws://127.0.0.1:${options.port}${request.path}`, protocols.length === 0 ? undefined : { protocols }).pipe(
        Effect.mapError(socketRefusal(options)),
      )
      const reader = yield* socket.reader.pipe(Effect.mapError(socketRefusal(options)))
      const writer = yield* socket.writer

      return {
        _tag: 'Ws',
        headers: {},
        receive: reader.pull.pipe(
          Effect.map(frames => frames.map(frameOf)),
          // A closed socket is how a WebSocket ends: pass the close frame on instead of failing the stream.
          Effect.catchTag('SocketError', error =>
            error.reason._tag === 'SocketCloseError'
              ? Effect.succeed([{ _tag: 'Close', code: error.reason.code, reason: error.reason.closeReason ?? '' } satisfies PortalWsFrame])
              : Effect.fail(socketRefusal(options)(error)),
          ),
        ),
        send: (frame: PortalWsFrame) =>
          writer
            .write(frame._tag === 'Close' ? new Socket.CloseEvent(frame.code, frame.reason) : frame._tag === 'Text' ? frame.text : frame.bytes)
            .pipe(Effect.mapError(socketRefusal(options))),
      }
    })

/** Sends one portal stream's request to the owner's local port: HTTP normally, frames when the browser upgraded. */
export const forwardPortal =
  (options: PortalForwardOptions) =>
  (request: PortalRequest): Effect.Effect<PortalAnswer<PortalForwardRefused>, PortalForwardRefused, Socket.WebSocketConstructor | Scope.Scope> =>
    request.upgrade ? forwardUpgrade(options)(request) : forwardHttp(options)(request)
