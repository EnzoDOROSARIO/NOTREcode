import { Colors, plain, type Style } from './style.ts'
import { Text } from './text.ts'

/**
 * One frame: a grid of cells, each a grapheme and a style. A wide grapheme takes its cell and the next, which holds ''.
 * Views draw into a fresh screen; the renderer diffs it against the previous one.
 */
export interface Screen {
  readonly width: number
  readonly height: number
  readonly chars: Array<string>
  readonly styles: Array<Style>
  readonly keys: Array<string>
}

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const plainKey = Colors.key(plain)

const createScreen = (width: number, height: number): Screen => {
  const size = Math.max(0, width) * Math.max(0, height)
  return {
    width: Math.max(0, width),
    height: Math.max(0, height),
    chars: Array.from({ length: size }, () => ' '),
    styles: Array.from({ length: size }, () => plain),
    keys: Array.from({ length: size }, () => plainKey),
  }
}

const setCell = (screen: Screen, x: number, y: number, char: string, style: Style, key: string) => {
  const index = y * screen.width + x
  screen.chars[index] = char
  screen.styles[index] = style
  screen.keys[index] = key
}

/** The columns of the canvas unit holding `x`: a wide grapheme's lead and its continuation, or the cell alone. */
const unitSpan = (screen: Screen, x: number, y: number) => {
  const row = y * screen.width
  if (screen.chars[row + x] === '') return x > 0 ? { start: x - 1, end: x } : { start: x, end: x }
  if (Text.graphemeWidth(screen.chars[row + x] ?? '') === 2 && x + 1 < screen.width && screen.chars[row + x + 1] === '') return { start: x, end: x + 1 }
  return { start: x, end: x }
}

/**
 * Blanks every cell of the grapheme covering `x, y`, each keeping its own style: half a wide grapheme is not a state the
 * terminal can show or the diff can reconstruct, so an overwritten half takes the other half with it.
 */
const clearUnit = (screen: Screen, x: number, y: number): void => {
  if (y < 0 || y >= screen.height || x < 0 || x >= screen.width) return
  const { start, end } = unitSpan(screen, x, y)
  for (let column = start; column <= end && column < screen.width; column++) screen.chars[y * screen.width + column] = ' '
}

/**
 * Writes `text` (one line; newlines are not interpreted) at `x, y`, clipped to `maxX` (default: the screen's right
 * edge). Returns the column after the last written cell. A wide grapheme that would straddle the edge is not drawn.
 */
const put = (screen: Screen, x: number, y: number, text: string, style: Style = plain, maxX = screen.width): number => {
  if (y < 0 || y >= screen.height) return x
  const limit = Math.min(maxX, screen.width)
  const key = Colors.key(style)
  let column = x
  for (const grapheme of Text.graphemes(text)) {
    const width = Text.graphemeWidth(grapheme)
    if (width === 0) continue
    if (column + width > limit) break
    if (column >= 0) {
      for (let covered = column; covered < column + width; covered++) clearUnit(screen, covered, y)
      setCell(screen, column, y, grapheme, style, key)
      if (width === 2) setCell(screen, column + 1, y, '', style, key)
    }
    column += width
  }
  return column
}

/** Paints a rectangle with spaces in `style` (backgrounds, overlays). */
const fill = (screen: Screen, rect: Rect, style: Style = plain): void => {
  const key = Colors.key(style)
  for (let y = Math.max(0, rect.y); y < Math.min(screen.height, rect.y + rect.height); y++)
    for (let x = Math.max(0, rect.x); x < Math.min(screen.width, rect.x + rect.width); x++) {
      clearUnit(screen, x, y)
      setCell(screen, x, y, ' ', style, key)
    }
}

/** Restyles cells without changing their text (a selected row keeps its content and gets the highlight). */
const restyle = (screen: Screen, rect: Rect, change: (style: Style) => Style): void => {
  for (let y = Math.max(0, rect.y); y < Math.min(screen.height, rect.y + rect.height); y++)
    for (let x = Math.max(0, rect.x); x < Math.min(screen.width, rect.x + rect.width); x++) {
      const index = y * screen.width + x
      const next = change(screen.styles[index] ?? plain)
      screen.styles[index] = next
      screen.keys[index] = Colors.key(next)
    }
}

/**
 * Dims every cell above `rows` that `rect` does not cover: the frame an overlay sits on, so a pane border or a line of
 * prose reads as behind it instead of through it.
 */
const scrim = (screen: Screen, rect: Rect, rows: number): void => {
  const change = (style: Style): Style => ({ ...style, dim: true })
  const last = Math.min(screen.height, Math.max(0, rows))
  for (let y = 0; y < last; y++) {
    if (y < rect.y || y >= rect.y + rect.height) {
      restyle(screen, { x: 0, y, width: screen.width, height: 1 }, change)
      continue
    }
    const right = Math.max(0, Math.min(screen.width, rect.x + rect.width))
    restyle(screen, { x: 0, y, width: Math.max(0, Math.min(screen.width, rect.x)), height: 1 }, change)
    restyle(screen, { x: right, y, width: screen.width - right, height: 1 }, change)
  }
}

/** A box border (`┌─┐│└┘`) around `rect`, with an optional title on the top edge. */
const box = (screen: Screen, rect: Rect, style: Style, title = ''): void => {
  if (rect.width < 2 || rect.height < 2) return
  const right = rect.x + rect.width - 1
  const bottom = rect.y + rect.height - 1
  put(screen, rect.x, rect.y, `┌${'─'.repeat(rect.width - 2)}┐`, style)
  put(screen, rect.x, bottom, `└${'─'.repeat(rect.width - 2)}┘`, style)
  for (let y = rect.y + 1; y < bottom; y++) {
    put(screen, rect.x, y, '│', style)
    put(screen, right, y, '│', style)
  }
  if (title !== '') put(screen, rect.x + 2, rect.y, ` ${title} `, { ...style, bold: true }, right - 1)
}

/** The frame as plain text: one line per row, trailing spaces trimmed. What snapshots and artifacts compare. */
const toPlainText = (screen: Screen): string => {
  const lines: Array<string> = []
  for (let y = 0; y < screen.height; y++)
    lines.push(
      screen.chars
        .slice(y * screen.width, (y + 1) * screen.width)
        .join('')
        .trimEnd(),
    )
  return lines.join('\n')
}

/** Drawing into a `Screen`: text, fills, highlights, boxes, and the plain-text view snapshots compare. */
export class Canvas {
  static readonly create = createScreen
  static readonly put = put
  static readonly fill = fill
  static readonly restyle = restyle
  static readonly scrim = scrim
  static readonly box = box
  static readonly toPlainText = toPlainText
}
