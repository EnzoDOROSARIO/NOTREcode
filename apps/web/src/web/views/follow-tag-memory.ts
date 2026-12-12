import { Option, Schema } from 'effect'

/**
 * Where this browser last parked the following tag (`follow-frame.ts`): a spot inside the window, as a fraction of it, so
 * the same spot holds when the window is another size — a dragged tag does not run off a phone's narrower page. Where the
 * tag sits belongs to this page alone, never to the server or the thread, so it is kept here and a browser that refuses
 * storage docks it again.
 */

const key = 'notrecode.followTag'

const Stored = Schema.Struct({ x: Schema.Number, y: Schema.Number })

/** A spot inside the window: the tag's top-left, `x` across and `y` down, each `0`–`1`. */
export type FollowTagSpot = typeof Stored.Type

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Stored))
const encode = Schema.encodeSync(Schema.fromJsonString(Stored))

/**
 * Where a follow's tag stands until a person moves it: the middle of the window's bottom edge, on the status bar's empty
 * span (`follow-frame.ts` draws it there by its docked style); an arrow key on a docked tag moves it from here.
 */
const dockedSpot: FollowTagSpot = { x: 0.5, y: 1 }

/** A spot kept inside the window: a drag or a key past an edge stops at it. */
const clampSpot = (spot: FollowTagSpot): FollowTagSpot => ({
  x: Math.min(1, Math.max(0, spot.x)),
  y: Math.min(1, Math.max(0, spot.y)),
})

/** The spot this browser last kept; none until a person moves the tag. */
const readFollowTag = (): Option.Option<FollowTagSpot> => {
  try {
    const text = globalThis.localStorage?.getItem(key) ?? null
    return text === null ? Option.none() : decode(text)
  } catch {
    return Option.none()
  }
}

const writeFollowTag = (spot: FollowTagSpot): void => {
  try {
    globalThis.localStorage?.setItem(key, encode(clampSpot(spot)))
  } catch {
    // Storage refused: the spot holds as long as this page.
  }
}

/** Where a follow's tag hangs and how this browser keeps it: one owner for the frame and the test. */
export class FollowTagMemory {
  static readonly docked = dockedSpot
  static readonly clamp = clampSpot
  static readonly read = readFollowTag
  static readonly write = writeFollowTag
  /** The key this browser keeps the spot under, for the test that proves it outlives a mount. */
  static readonly key = key
}
