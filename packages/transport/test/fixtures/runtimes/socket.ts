import { Effect, Queue } from 'effect'
import { Socket } from 'effect/socket'

/**
 * What a runtime's own WebSocket object can do once it accepted a connection. Bun's `ServerWebSocket` and workerd's
 * server side of a `WebSocketPair` both offer exactly this much; neither is an Effect socket.
 */
export interface RawSocket {
  readonly send: (text: string) => void
  readonly close: (code: number, reason: string) => void
}

/** A `Socket` the transport can serve, plus the two events the runtime's own handlers hand it. */
export interface RuntimeSocket {
  readonly socket: Socket.Socket
  /** One text frame arrived from the peer. */
  readonly receive: (text: string) => void
  /** The runtime closed the connection (or the peer did): every later pull fails with this close. */
  readonly shut: (code: number, reason: string) => void
}

type Frame = { readonly _tag: 'Text'; readonly text: string } | { readonly _tag: 'Closed'; readonly error: Socket.SocketError }

const decoder = new TextDecoder()

/**
 * The transport's `serveSocket` takes an Effect `Socket`; a runtime hands over its own WebSocket and its own events.
 * This bridges the two: frames the runtime delivers go into one queue the reader pulls, and writes go straight out.
 */
export const runtimeSocket = (raw: RawSocket) =>
  Effect.gen(function* () {
    // audit-justified unbounded-queue: the runtime delivers frames as they arrive and the transport's reader drains them; a bound here would drop protocol frames
    const frames = yield* Queue.unbounded<Frame>()

    const closed = (code: number, reason: string) => new Socket.SocketError({ reason: new Socket.SocketCloseError({ code, closeReason: reason }) })
    const reader: Socket.Reader<string> = {
      // One batch per pull, waiting for the first frame: `Queue.takeAll` returns as soon as anything is queued and
      // keeps the frames that arrived with it, so a Hello and the calls behind it cost one pull.
      pull: Effect.suspend(() => Queue.takeAll(frames)).pipe(
        Effect.flatMap(batch => {
          const [head, ...rest] = batch
          if (head._tag === 'Closed') return Effect.fail(head.error)
          const texts: [string, ...Array<string>] = [head.text]
          for (const frame of rest) {
            if (frame._tag === 'Text') texts.push(frame.text)
            // The close came after the frames it ends: it stays queued, so the next pull reports it in order.
            else Queue.offerUnsafe(frames, frame)
          }
          return Effect.succeed(texts)
        }),
      ),
      upgrade: Socket.SocketUpgradeError.unsupported,
    }
    const write = (chunk: Uint8Array | string | Socket.CloseEvent) =>
      Effect.sync(() => {
        if (typeof chunk === 'string') raw.send(chunk)
        else if (chunk instanceof Socket.CloseEvent) raw.close(chunk.code, chunk.reason ?? '')
        else raw.send(decoder.decode(chunk))
      })
    const writer: Socket.Writer = { write, writeAll: chunks => Effect.forEach(chunks, write, { discard: true }) }
    const runtime: RuntimeSocket = {
      socket: Socket.make({ reader: Effect.succeed(reader), writer: Effect.succeed(writer) }),
      receive: text => Queue.offerUnsafe(frames, { _tag: 'Text', text }),
      shut: (code, reason) => Queue.offerUnsafe(frames, { _tag: 'Closed', error: closed(code, reason) }),
    }
    return runtime
  })
