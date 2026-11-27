import { Effect, Queue } from 'effect'
import type { Socket } from 'effect/socket'

/**
 * Every byte one socket carries, in order, to any number of consumers in turn. The socket's own `reader` is single-shot by
 * contract (a second `reader` fails the socket), while a LAN connection is read first for its handshake lines and then for
 * its records: one reader for the connection's life, handed to both.
 */
export interface SocketBytes {
  /** The next bytes the peer sent, in arrival order. Fails once the connection ended. */
  readonly pull: Effect.Effect<Uint8Array, Error>
}

/**
 * Spawns one reader of `socket` inside the caller's scope and queues the bytes it delivers, each frame as one pull: a
 * transport's batching (a whole TCP read, a whole WebSocket message) is invisible to the consumers.
 */
export const openBytes = (socket: Socket.Socket) =>
  Effect.gen(function* () {
    // The queue carries no error type of its own: a poll takes what arrived, and its ending is the transport's, reported
    // by the fiber that drains it instead of on the channel.
    const queue = yield* Queue.unbounded<Uint8Array, Socket.SocketError>()
    const reader = yield* socket.reader
    const read: Effect.Effect<never, Socket.SocketError> = Effect.suspend(() =>
      reader.pull.pipe(
        Effect.flatMap(batch =>
          Effect.forEach(batch, frame => Queue.offer(queue, typeof frame === 'string' ? new TextEncoder().encode(frame) : frame), { discard: true }),
        ),
        Effect.andThen(read),
      ),
    )
    yield* read.pipe(
      Effect.onError(cause => Queue.failCause(queue, cause)),
      Effect.forkScoped,
    )
    return { pull: Queue.take(queue) } satisfies SocketBytes
  })
