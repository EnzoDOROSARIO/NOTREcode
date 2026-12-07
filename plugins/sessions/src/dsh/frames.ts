/**
 * Frame boundaries in a zstd stream made of concatenated frames, read from the frame and block headers alone (RFC 8878
 * §3.1): no byte is decompressed. DSH appends one frame per write to `session.v4.jsonl.zstd`, so a long session holds
 * tens of thousands of frames, and a reader that only wants the newest messages decodes the last few. A frame still being
 * written (its last block not on disk yet) ends the walk: `complete` is where it starts, the next read resumes there.
 */

const frameMagic = 0xfd_2f_b5_28
/** Skippable frames carry `0x184D2A5?` and a 4-byte length; they hold no data. */
const skippableMask = 0xff_ff_ff_f0
const skippableMagic = 0x18_4d_2a_50

export interface FrameBounds {
  /** `[start, end)` byte offsets of each data frame, in file order. */
  readonly frames: ReadonlyArray<readonly [number, number]>
  /** Where the walk stopped: the end of the last complete frame, so `bytes.length` when nothing is cut. */
  readonly complete: number
}

const u32 = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16) | ((bytes[at + 3] ?? 0) << 24)) >>> 0

const dictionaryIdBytes = [0, 1, 2, 4] as const
const contentSizeBytes = [0, 2, 4, 8] as const

/** One frame's end, or undefined when it runs past the bytes on hand. */
const frameEnd = (bytes: Uint8Array, start: number): number | undefined => {
  let at = start + 4
  if (at >= bytes.length) return undefined
  const descriptor = bytes[at] ?? 0
  at += 1
  const singleSegment = (descriptor >> 5) & 1
  const hasChecksum = (descriptor >> 2) & 1
  if (singleSegment === 0) at += 1
  at += dictionaryIdBytes[descriptor & 3] ?? 0
  const sizeFlag = descriptor >> 6
  at += sizeFlag === 0 ? singleSegment : (contentSizeBytes[sizeFlag] ?? 0)
  for (;;) {
    if (at + 3 > bytes.length) return undefined
    const header = (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16)
    at += 3
    const last = header & 1
    const type = (header >> 1) & 3
    // An RLE block stores its one byte once, whatever size it expands to.
    at += type === 1 ? 1 : header >> 3
    if (last === 1) break
  }
  if (hasChecksum === 1) at += 4
  return at > bytes.length ? undefined : at
}

/** The data frames of `bytes` (from offset `from`), skipping skippable frames; anything else ends the walk where it is. */
export const zstdFrames = (bytes: Uint8Array, from = 0): FrameBounds => {
  const frames: Array<readonly [number, number]> = []
  let at = from
  while (at + 4 <= bytes.length) {
    const magic = u32(bytes, at)
    if (magic === frameMagic) {
      const end = frameEnd(bytes, at)
      if (end === undefined) break
      frames.push([at, end])
      at = end
      continue
    }
    if ((magic & skippableMask) >>> 0 === skippableMagic) {
      if (at + 8 > bytes.length) break
      const end = at + 8 + u32(bytes, at + 4)
      if (end > bytes.length) break
      at = end
      continue
    }
    break
  }
  return { frames, complete: at }
}
