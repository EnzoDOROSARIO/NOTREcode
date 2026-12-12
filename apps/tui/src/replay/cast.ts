import { Option } from 'effect'
import type { TuiFrame } from './frames.ts'

/**
 * A tape as an [asciicast v2](https://docs.asciinema.org/manual/asciicast/v2/) file: the recording's frames written as
 * NDJSON — a header, then one `o` event per frame carrying the bytes the loop wrote — so a `.notrereplay` can be watched
 * where `.notrereplay` has no player (a browser with asciinema-player, an issue, a README). Data in, data out: no kernel, no
 * socket, no terminal and no file, and the archive stays the playback source. A cast carries what a viewer needs to draw
 * the frames, never a recorded answer.
 *
 * The bytes are the loop's own diffs (`frames.ts`), so a cast is the stream a terminal received rather than a redraw: a
 * viewer that applies the events in order ends on the frame the player's own viewer ends on. A frame drawn at another size
 * is a full repaint (`Paint.frame` decides that), so it is announced with an `r` event first — a viewer that missed it
 * would paint a repaint for the wrong geometry.
 */

/** How long one frame stays when the recording declares no offsets: the TUI player's own default pace. */
const paceMillis = 500

export interface CastOptions {
  /** The frames to write, in the order they were drawn. A tape without one has no cast: the header's geometry is a frame's. */
  readonly frames: ReadonlyArray<TuiFrame>
  /**
   * The recording's own offsets, one millisecond value per frame — the offsets its `render` records declare. Omitted spaces
   * the frames `frameMillis` apart, which is what a tape recorded without a timeline has.
   */
  readonly offsetsMillis?: ReadonlyArray<number> | undefined
  /** The pace per frame used when `offsetsMillis` is omitted. */
  readonly frameMillis?: number | undefined
  /** The header's title: the file a person opens, so a viewer's tab says which session it is. */
  readonly title?: string | undefined
}

/** A time as asciicast writes it: seconds, to the millisecond, never negative. */
const secondsOf = (millis: number): number => Number((Math.max(0, millis) / 1000).toFixed(3))

/**
 * Writes the frames as a cast, or nothing when the tape holds no frame — then there is no geometry to write a header from,
 * and the caller says so with the words it already uses for a recording it cannot draw. Times never go backwards:
 * asciicast v2 requires it, and a forced tape — a reach back to an earlier frame, a frame the recorder stamped before the
 * one before it — would otherwise be a file a viewer refuses.
 */
export const toCast = (options: CastOptions): Option.Option<string> => {
  const first = options.frames[0]
  if (first === undefined) return Option.none()
  const geometry = { version: 2, width: first.width, height: first.height }
  const header = options.title === undefined ? geometry : { ...geometry, title: options.title }
  const lines: Array<string> = [JSON.stringify(header)]
  let width = first.width
  let height = first.height
  let previous = 0
  options.frames.forEach((frame, index) => {
    const declared = options.offsetsMillis?.[index] ?? index * (options.frameMillis ?? paceMillis)
    const time = Math.max(previous, secondsOf(declared))
    previous = time
    if (frame.width !== width || frame.height !== height) {
      width = frame.width
      height = frame.height
      lines.push(JSON.stringify([time, 'r', `${width}x${height}`]))
    }
    lines.push(JSON.stringify([time, 'o', frame.bytes]))
  })
  return Option.some(`${lines.join('\n')}\n`)
}
