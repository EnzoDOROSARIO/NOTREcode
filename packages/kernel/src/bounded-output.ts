import { Effect, Stream } from 'effect'

/**
 * What a command's output reads as once a caller bounds it: the tail of it, with the count of what was dropped, because
 * the end of a failure says why. `decode` takes the chunks a capture already holds; `capture` reads a stream into the
 * same text while keeping at most `maxBytes` in memory. Both answer byte for byte the same.
 */
export interface BoundedOutput {
  readonly decode: (chunks: ReadonlyArray<Uint8Array>) => string
  readonly capture: <E, R>(stream: Stream.Stream<Uint8Array, E, R>) => Effect.Effect<string, E, R>
}

const decoder = new TextDecoder()

/**
 * Bounds one command's output at `maxBytes`: the whole text while it fits, else its last `maxBytes` bytes behind a line
 * naming what was dropped. The cut lands on a byte, and a leading partial character's continuation bytes are skipped,
 * so it is never printed as `U+FFFD`; a replacement character the command printed is kept. `maxBytes` may differ per
 * call (a `jj file list` on a monorepo prints far more paths than a diff does).
 */
export const boundedOutput = (options: { readonly maxBytes: number }): BoundedOutput => {
  /** `kept` is the tail of `droppedBefore + kept.length` bytes that arrived. */
  const report = (kept: Uint8Array, droppedBefore: number): string => {
    const dropped = Math.max(0, droppedBefore + kept.length - options.maxBytes)
    if (dropped === 0) return decoder.decode(kept)
    let start = Math.max(0, kept.length - options.maxBytes)
    // A UTF-8 character is at most 4 bytes: skipping up to 3 continuation bytes lands past the cut's partial one, and
    // stops before anything that starts a character of its own (a printed `U+FFFD` starts with `0xEF`).
    for (let skipped = 0; skipped < 3 && start < kept.length && ((kept[start] ?? 0) & 0xc0) === 0x80; skipped += 1) {
      start += 1
    }
    return `… (${dropped} bytes dropped)\n${decoder.decode(kept.subarray(start))}`
  }

  const concatenate = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
    const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return bytes
  }

  /** The kept tail of a stream: its chunks, their total size, and how many bytes left the window. */
  interface OutputWindow {
    readonly chunks: ReadonlyArray<Uint8Array>
    readonly size: number
    readonly dropped: number
  }

  return {
    decode: chunks => report(concatenate(chunks), 0),
    capture: stream =>
      Stream.runFold(
        stream,
        (): OutputWindow => ({ chunks: [], size: 0, dropped: 0 }),
        (state, chunk) => {
          const chunks = [...state.chunks, chunk]
          let size = state.size + chunk.length
          let dropped = state.dropped
          // Whole chunks leave, oldest first, while the window still holds `maxBytes`: never a partial one, so the text
          // stays exact. The window keeps at most `maxBytes` plus the last chunk's length.
          while (chunks.length > 1 && size - (chunks[0]?.length ?? 0) >= options.maxBytes) {
            const first = chunks.shift()
            size -= first?.length ?? 0
            dropped += first?.length ?? 0
          }
          return { chunks, size, dropped }
        },
      ).pipe(Effect.map(state => report(concatenate(state.chunks), state.dropped))),
  }
}
