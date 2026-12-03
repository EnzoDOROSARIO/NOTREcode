import { Effect, Stream } from 'effect'

interface Collected {
  readonly chunks: ReadonlyArray<Uint8Array>
  readonly bytes: number
}

const concat = (collected: Collected): Uint8Array => {
  const out = new Uint8Array(collected.bytes)
  let offset = 0
  for (const chunk of collected.chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Byte-stream helpers that never buffer more than their bound. Ported from `@dshfiles/tweet-context` (MIT). */
export class Bytes {
  /** Collect a byte stream, failing as soon as it grows past `maxBytes` so an oversized body or pipe is never buffered whole. */
  static readonly bounded = <E, Overflow>(input: {
    readonly stream: Stream.Stream<Uint8Array, E>
    readonly maxBytes: number
    readonly onOverflow: () => Overflow
  }): Effect.Effect<Uint8Array, E | Overflow> =>
    Effect.map(
      Stream.runFoldEffect(
        input.stream,
        (): Collected => ({ chunks: [], bytes: 0 }),
        (collected, chunk) => {
          const bytes = collected.bytes + chunk.byteLength
          if (bytes > input.maxBytes) return Effect.fail(input.onOverflow())
          return Effect.succeed({ chunks: [...collected.chunks, chunk], bytes })
        },
      ),
      concat,
    )

  /** Drain a stream completely (so a child never blocks on a full pipe) and keep only its first `maxBytes`, as text. */
  static readonly truncatedText = <E>(stream: Stream.Stream<Uint8Array, E>, maxBytes: number): Effect.Effect<string, E> =>
    Effect.map(
      Stream.runFoldEffect(
        stream,
        (): Collected => ({ chunks: [], bytes: 0 }),
        (kept, chunk) => {
          const room = maxBytes - kept.bytes
          if (room <= 0) return Effect.succeed(kept)
          const part = chunk.byteLength <= room ? chunk : chunk.subarray(0, room)
          return Effect.succeed({ chunks: [...kept.chunks, part], bytes: kept.bytes + part.byteLength })
        },
      ),
      kept => new TextDecoder().decode(concat(kept)),
    )
}
