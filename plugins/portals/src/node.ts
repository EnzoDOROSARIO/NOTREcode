import * as NodeHttpServerRequest from '@effect/platform-node/NodeHttpServerRequest'
import * as NodeWS from '@effect/platform-node/NodeWS'
import { Effect } from 'effect'
import type { HttpServerRequest } from 'effect/http'

/** The Node side of a portal's WebSockets, kept in this one module: both halves that let a slow browser slow the app. */

/**
 * The client that reads the local app's WebSocket. Node's global `WebSocket` cannot pause, so every frame the app sends
 * waits in this process; the `ws` package stops reading at 64 KiB, and the app then sees its own socket fill up.
 */
export const layerLocalAppSocket = NodeWS.layerWebSocketConstructor

/**
 * Waits while a browser reads its upgraded WebSocket slower than this process writes. A write only hands the frame to
 * Node, which queues it without a bound, so a pump that does not wait here holds everything the browser has not read.
 * A socket that closes ends the wait: the reader reports the close.
 */
export const browserCaughtUp = (request: HttpServerRequest.HttpServerRequest): Effect.Effect<void> =>
  Effect.suspend(() => {
    const { socket } = NodeHttpServerRequest.toIncomingMessage(request)
    if (socket.destroyed || !socket.writableNeedDrain) return Effect.void
    return Effect.callback<void>(resume => {
      const stop = () => {
        socket.off('drain', done)
        socket.off('close', done)
      }
      const done = () => {
        stop()
        resume(Effect.void)
      }
      socket.on('drain', done)
      socket.on('close', done)
      return Effect.sync(stop)
    })
  })
