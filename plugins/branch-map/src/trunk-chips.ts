import type { Orientation, Point } from './layout.ts'

/** The height of one row of chips beside main. */
const row = 22
/** Between a chip and what follows it, and between main's line and a chip beside it. */
const gap = 8
const besideMain = 12
/** The word "parked" at its drawn size, rounded up. */
const parkedWidth = 40

interface Head {
  /** Where the head sits on main, in screen pixels. */
  readonly at: Point
  /** Its chip's width. */
  readonly badge: number
  /** The width of the words after the chip (`↓2`), 0 without any. */
  readonly after: number
}

/** The left end and text baseline of each chip, and in landscape of the word "parked". */
interface TrunkPlaces {
  readonly local: Point
  readonly remote: Point | null
  readonly parked: Point
}

const widthOf = (head: Head) => head.badge + (head.after === 0 ? 0 : gap + head.after)

/** Screen room, in pixels, the chips need to the right of main in portrait. */
export const trunkRoom = (heads: ReadonlyArray<Pick<Head, 'badge' | 'after'>>): number =>
  besideMain + Math.max(0, ...heads.map(head => widthOf({ at: [0, 0], ...head }))) + gap

/** Right of main, pulled back into the view when main itself is in it. */
const besideLine = (head: Head, width: number) => {
  const x = head.at[0] + besideMain
  return head.at[0] > width ? x : Math.min(x, width - widthOf(head) - gap)
}

/**
 * Where the chips of main and its remote go, and in landscape the word "parked", so that none covers another. Portrait
 * stacks the chips beside main in the order of their heads; landscape sets them under main, on two rows when they are
 * close, and moves "parked" past the chips it would sit under.
 */
export const placeTrunkChips = (input: {
  readonly orientation: Orientation
  readonly width: number
  /** main's newest end, where the live and parked sides are named. */
  readonly end: Point
  readonly local: Head
  readonly remote: Head | null
}): TrunkPlaces => {
  const { local, remote, width, end } = input
  if (input.orientation === 'portrait') {
    const y = local.at[1] + 4
    const parked: Point = [end[0] + gap, 18]
    if (remote === null) return { local: [besideLine(local, width), y], remote: null, parked }
    const own = remote.at[1] + 4
    const step = remote.at[1] <= local.at[1] ? -row : row
    return { local: [besideLine(local, width), y], remote: [besideLine(remote, width), Math.abs(own - y) < row ? y + step : own], parked }
  }

  const under = (head: Head, line: number): Point => [head.at[0] - head.badge / 2, head.at[1] + 26 + line * row]
  const close = remote !== null && Math.abs(remote.at[0] - local.at[0]) < remote.badge + 60
  const chips = { local: under(local, 0), remote: remote === null ? null : under(remote, close ? 1 : 0) }
  const firstRow = [
    { from: chips.local[0], to: chips.local[0] + widthOf(local) },
    ...(remote === null || chips.remote === null || close ? [] : [{ from: chips.remote[0], to: chips.remote[0] + widthOf(remote) }]),
  ].toSorted((a, b) => a.from - b.from)
  let x = end[0] + besideMain
  for (const taken of firstRow) if (x < taken.to + gap && x + parkedWidth > taken.from - gap) x = taken.to + besideMain
  const fits = x + parkedWidth <= width
  return { ...chips, parked: fits ? [x, end[1] + 20] : [end[0] + besideMain, end[1] + 26 + (close ? 2 : 1) * row] }
}
