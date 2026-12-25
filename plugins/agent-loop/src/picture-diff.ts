/**
 * Where two pictures of the same screen differ, as a few boxes to outline (the visual review, `src/ui/visual-review.ts`).
 *
 * Boxes are drawn only where they say something: two sizes do not line up, and when most of the picture changed a box
 * around everything points nowhere, so both cases are named instead. Pure: the page reads the pixels, this compares them.
 */

/** A picture's pixels, four bytes each (`ImageData`). */
export interface Raster {
  readonly width: number
  readonly height: number
  readonly data: ArrayLike<number>
}

/** One changed area, in fractions of the picture, so it is placed at every size the picture is drawn. */
export interface ChangedArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type PictureDiff =
  | { readonly kind: 'sizes' }
  | { readonly kind: 'same' }
  | { readonly kind: 'most' }
  | { readonly kind: 'areas'; readonly areas: ReadonlyArray<ChangedArea> }

/** The side of one compared cell in pixels: about a line of text, so the letters of one changed word are one area. */
const cellSide = 16
/** How far a pixel's red, green and blue move together before it counts: below it is the encoder's noise. */
const pixelMoves = 60
/** Changed pixels in a cell before the cell counts. */
const cellPixels = 3
/** Past this share of the picture an outline points nowhere. */
const mostOfIt = 0.4
/** More boxes than this read as noise: close ones are joined until fewer are left. */
const maxAreas = 12
/** Cells between two boxes that still read as one change: about a line of text. */
const closeCells = 2

interface Grid {
  readonly columns: number
  readonly rows: number
  readonly cells: Uint8Array
}

const changedCells = (before: Raster, after: Raster): Grid => {
  const { width, height } = after
  const columns = Math.ceil(width / cellSide)
  const rows = Math.ceil(height / cellSide)
  const counts = new Uint32Array(columns * rows)
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y / cellSide) * columns
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      const moved =
        Math.abs((before.data[at] ?? 0) - (after.data[at] ?? 0)) +
        Math.abs((before.data[at + 1] ?? 0) - (after.data[at + 1] ?? 0)) +
        Math.abs((before.data[at + 2] ?? 0) - (after.data[at + 2] ?? 0))
      if (moved > pixelMoves) {
        const cell = row + Math.floor(x / cellSide)
        counts[cell] = (counts[cell] ?? 0) + 1
      }
    }
  }

  return { columns, rows, cells: Uint8Array.from(counts, count => (count >= cellPixels ? 1 : 0)) }
}

/** The same grid at half the detail: a coarse cell counts when any of its four does, which joins areas close together. */
const coarser = ({ columns, rows, cells }: Grid): Grid => {
  const next = { columns: Math.ceil(columns / 2), rows: Math.ceil(rows / 2) }
  const joined = new Uint8Array(next.columns * next.rows)
  cells.forEach((changed, at) => {
    if (changed === 1) joined[Math.floor(Math.floor(at / columns) / 2) * next.columns + Math.floor((at % columns) / 2)] = 1
  })

  return { ...next, cells: joined }
}

/** The box around each group of touching changed cells, in cells, top to bottom. */
const boxesOf = ({ columns, rows, cells }: Grid) => {
  const seen = new Uint8Array(cells.length)
  const boxes: Array<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }> = []
  for (let start = 0; start < cells.length; start += 1) {
    if (cells[start] !== 1 || seen[start] === 1) continue
    let [left, top, right, bottom] = [columns, rows, 0, 0]
    const waiting = [start]
    seen[start] = 1
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      const x = at % columns
      const y = Math.floor(at / columns)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
      for (let nextY = Math.max(0, y - 1); nextY <= Math.min(rows - 1, y + 1); nextY += 1)
        for (let nextX = Math.max(0, x - 1); nextX <= Math.min(columns - 1, x + 1); nextX += 1) {
          const next = nextY * columns + nextX
          if (cells[next] === 1 && seen[next] !== 1) {
            seen[next] = 1
            waiting.push(next)
          }
        }
    }
    boxes.push({ left, top, right, bottom })
  }

  return boxes
}

type Box = ReturnType<typeof boxesOf>[number]

/** Boxes closer than `gap` cells read as one change: joined until each stands alone, still top to bottom. */
const joined = (boxes: ReadonlyArray<Box>, gap: number): ReadonlyArray<Box> => {
  const apart: Array<Box> = []
  for (let box of boxes) {
    for (let at = 0; at < apart.length;) {
      const other = apart[at]
      if (
        other !== undefined &&
        box.left - other.right <= gap &&
        other.left - box.right <= gap &&
        box.top - other.bottom <= gap &&
        other.top - box.bottom <= gap
      ) {
        box = {
          left: Math.min(box.left, other.left),
          top: Math.min(box.top, other.top),
          right: Math.max(box.right, other.right),
          bottom: Math.max(box.bottom, other.bottom),
        }
        apart.splice(at, 1)
        // The larger box may now reach one it was apart from.
        at = 0
      } else at += 1
    }
    apart.push(box)
  }

  return apart.toSorted((one, two) => one.top - two.top || one.left - two.left)
}

/** What differs between two pictures of one screen. */
export const pictureDiff = (before: Raster, after: Raster): PictureDiff => {
  if (before.width !== after.width || before.height !== after.height) return { kind: 'sizes' }
  let grid = changedCells(before, after)
  const changed = grid.cells.reduce((sum, cell) => sum + cell, 0)
  if (changed === 0) return { kind: 'same' }
  if (changed > grid.cells.length * mostOfIt) return { kind: 'most' }
  let side = cellSide
  let boxes = boxesOf(grid)
  while (boxes.length > maxAreas) {
    grid = coarser(grid)
    side *= 2
    boxes = boxesOf(grid)
  }

  return {
    kind: 'areas',
    areas: joined(boxes, (closeCells * cellSide) / side).map(box => {
      const x = (box.left * side) / after.width
      const y = (box.top * side) / after.height
      return {
        x,
        y,
        width: Math.min(1, (box.right * side) / after.width) - x,
        height: Math.min(1, (box.bottom * side) / after.height) - y,
      }
    }),
  }
}
