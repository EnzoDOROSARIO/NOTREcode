import { Cause, Effect, Stream } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import type { PortalClient, PortalConversation, PortalUpgrade } from './mux.ts'
import { browserCaughtUp } from './node.ts'
import type { PortalWsFrame } from './wire.ts'

/**
 * The viewer's browser side of a portal: a real `HttpServerRequest` turned into the mux's request, and one upgraded
 * WebSocket pumped both ways. Both portal carriers that serve a browser origin (the `notre serve` gateway and
 * `notre portals attach`) use this file, so a browser sees one behavior whichever path carried it.
 */

/** Everything a portal carrier does with a browser request, in one place so the gateway and attach cannot drift. */
export class PortalBrowser {
  /** The headers the mux carries: every name effect/http parsed, with an unset one left out. */
  static headersOf(request: HttpServerRequest.HttpServerRequest) {
    const out: Record<string, string> = {}
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) out[name] = value
    return out
  }

  /** The request head the mux sends: the browser's path stays path-plus-query, headers as effect/http parsed them. */
  static requestOf(request: HttpServerRequest.HttpServerRequest) {
    return {
      method: request.method,
      path: request.url,
      headers: PortalBrowser.headersOf(request),
      upgrade: request.headers.upgrade?.toLowerCase() === 'websocket',
      protocols: (request.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .map(protocol => protocol.trim())
        .filter(protocol => protocol.length > 0),
    }
  }

  /** The portal origin the browser sees, for the forwarder's `Location` rewrite and `X-Forwarded-*`. */
  static originOf(host: string, port: number) {
    return `http://${host}:${port}`
  }
}

const html = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`

/** The mux conversation, or the portal's own refusal, as the browser's response. */
export class PortalBrowserResponses {
  /** The page a browser reads when the portal refuses it: the reason, and the one command or click that fixes it. */
  static refusal(options: { readonly status: number; readonly title: string; readonly reason: string; readonly hint: string }) {
    return HttpServerResponse.text(html(options.title, `${options.reason}<br><br>${options.hint}`), {
      status: options.status,
      contentType: 'text/html; charset=utf-8',
    })
  }

  /** What a mux conversation becomes for the browser: its status and headers, then its body as a response stream. */
  static of<E>(conversation: PortalConversation<E>) {
    return HttpServerResponse.stream(conversation.body, {
      status: conversation.head.status,
      headers: conversation.head.headers,
    })
  }
}

const closeEvent = (code: number, reason: string) => new Socket.CloseEvent(code, reason)

/** One browser frame as the mux carries it: text stays text, binary stays binary, a close ends the stream. */
const frameOf = (frame: Uint8Array | string | Socket.CloseEvent): PortalWsFrame =>
  frame instanceof Socket.CloseEvent
    ? { _tag: 'Close', code: frame.code, reason: frame.reason ?? '' }
    : typeof frame === 'string'
      ? { _tag: 'Text', text: frame }
      : { _tag: 'Binary', bytes: frame }

const browserChunkOf = (frame: PortalWsFrame) =>
  frame._tag === 'Close' ? closeEvent(frame.code, frame.reason) : frame._tag === 'Text' ? frame.text : frame.bytes

/**
 * Pumps one upgraded WebSocket between the browser and the portal mux until either side closes. The mux subscription
 * opens before the browser's first frame, so a greeting the local app sends on connect (Vite's HMR `connected`) is not
 * lost. The browser socket is upgraded only after the owner answered `101`: a refused upgrade becomes a plain response.
 */
export class PortalBrowserWebSocket {
  /** The recovery path a browser reads when the portal stream fails mid-way, per carrier. */
  static pump<E>(options: {
    readonly request: HttpServerRequest.HttpServerRequest
    readonly client: PortalClient<E>
    /** The recovery path the browser reads when the portal stream fails mid-way. */
    readonly hint: string
  }): Effect.Effect<HttpServerResponse.HttpServerResponse, never, import('effect').Scope.Scope> {
    const failed = (reason: string) => PortalBrowserResponses.refusal({ status: 502, title: 'The portal is not reachable', reason, hint: options.hint })
    return Effect.gen(function* () {
      const opened = yield* Effect.result(options.client.upgrade(PortalBrowser.requestOf(options.request)))
      if (opened._tag === 'Failure') return failed('the portal channel refused the WebSocket')
      if (opened.success._tag === 'Refused') return PortalBrowserResponses.of({ head: opened.success.head, body: opened.success.body })
      const upgraded: PortalUpgrade<E> & { readonly _tag: 'Upgraded' } = opened.success
      const socket = yield* options.request.upgrade
      const reader = yield* socket.reader
      const writer = yield* socket.writer
      const toPortal = Effect.gen(function* () {
        for (;;) {
          const frames = yield* reader.pull
          for (const frame of frames) {
            yield* upgraded.send(frameOf(frame))
            if (frame instanceof Socket.CloseEvent) return
          }
        }
      })
      const toBrowser = Stream.runForEach(upgraded.frames, frame => Effect.andThen(writer.write(browserChunkOf(frame)), browserCaughtUp(options.request)))
      // Whichever direction ends first ends this socket: the app closed, the browser closed, or the channel did.
      // Either direction ending is a normal end of this WebSocket; the reason is logged for the next bug report.
      yield* Effect.raceFirst(toPortal, toBrowser).pipe(Effect.catchCause(cause => Effect.logDebug('portal browser socket closed', Cause.pretty(cause))))
      yield* writer
        .write(closeEvent(1000, 'portal closed'))
        .pipe(Effect.catchCause(cause => Effect.logDebug('portal browser close frame not sent', Cause.pretty(cause))))

      return HttpServerResponse.empty()
    }).pipe(
      // A browser that left, a socket that dropped, a portal channel that ended: the answer is the refusal page. A defect
      // is this process's bug and fails as one instead of being shown as a portal problem.
      Effect.catchCause(cause =>
        Cause.hasDies(cause) ? Effect.die(cause) : Effect.succeed(failed(cause.reasons.length === 0 ? 'the portal socket closed' : 'the portal channel ended')),
      ),
    )
  }
}
