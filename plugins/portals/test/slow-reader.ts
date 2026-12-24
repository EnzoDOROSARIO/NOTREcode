import { WebSocket } from '@effect/platform-node/NodeWS'
import { Effect, Option, Queue } from 'effect'
import type { PortalWsFrame } from '../src/wire.ts'

/** A numbered binary frame: a test that drains the socket later proves none was lost or reordered. */
export const numbered = (index: number, size: number) => {
  const bytes = new Uint8Array(size)
  new DataView(bytes.buffer).setUint32(0, index)
  return bytes
}

export const numberOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)

/**
 * How many frames a dev server got rid of by the time it can send no more, or `total` when nothing held it back. Each
 * frame reports itself; half a second without a report is the end. A machine that pauses longer only makes the answer
 * smaller, so a test that asserts an upper bound never fails for it.
 */
export const sentBeforeStall = (sent: Queue.Dequeue<number>, total: number) =>
  Effect.gen(function* () {
    let count = 0
    while (count < total) {
      const next = yield* Queue.take(sent).pipe(Effect.timeoutOption('500 millis'))
      if (Option.isNone(next)) return count
      count += 1
    }

    return count
  })

/** A dev server socket held in memory: `total` numbered frames, one per read, then a close. */
export const numberedSocket = (options: { readonly total: number; readonly size: number }) =>
  Effect.gen(function* () {
    const sent = yield* Queue.unbounded<number>()
    /** What the browser side sent to the dev server. */
    const received = yield* Queue.unbounded<PortalWsFrame>()
    let next = 0
    const receive = Effect.gen(function* () {
      const index = next++
      if (index >= options.total) return [{ _tag: 'Close', code: 1000, reason: 'all sent' } satisfies PortalWsFrame]
      yield* Queue.offer(sent, index)
      // Other fibers run between two frames, as they do between two reads of a real socket.
      yield* Effect.yieldNow

      return [{ _tag: 'Binary', bytes: numbered(index, options.size) } satisfies PortalWsFrame]
    })

    return {
      sent,
      received,
      answer: { _tag: 'Ws' as const, headers: {}, receive, send: (frame: PortalWsFrame) => Queue.offer(received, frame).pipe(Effect.asVoid) },
    }
  })

/** A real browser-side WebSocket that opens and then reads nothing until `readAll`, which answers the frame numbers. */
export const pausedBrowser = (options: { readonly url: string; readonly headers: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const numbers: Array<number> = []
    const socket = yield* Effect.acquireRelease(
      Effect.callback<WebSocket, Error>(resume => {
        const opening = new WebSocket(options.url, { headers: options.headers, perMessageDeflate: false })
        opening.binaryType = 'nodebuffer'
        opening.on('message', (data: Uint8Array) => numbers.push(numberOf(data)))
        opening.on('error', error => resume(Effect.fail(error)))
        opening.on('open', () => {
          opening.pause()
          resume(Effect.succeed(opening))
        })
      }),
      opened => Effect.sync(() => opened.terminate()),
    )
    const readAll = Effect.callback<ReadonlyArray<number>>(resume => {
      socket.on('close', () => resume(Effect.succeed(numbers)))
      socket.resume()
    })

    return { readAll }
  })
