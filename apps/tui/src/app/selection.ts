import type { Rect, Screen } from '../render/screen.ts'
import type { Selection } from './model.ts'

interface Ordered {
  readonly from: { readonly x: number; readonly y: number }
  readonly to: { readonly x: number; readonly y: number }
}

/** The selection's top-left and bottom-right cells, whichever way the drag went. */
export const selectionOrder = (selection: Selection): Ordered => {
  const anchor = selection.anchor
  const head = selection.head
  const before = anchor.y < head.y || (anchor.y === head.y && anchor.x <= head.x)
  return before ? { from: anchor, to: head } : { from: head, to: anchor }
}

const clamp = (value: number, minimum: number, maximum: number) => Math.min(Math.max(value, minimum), maximum)

/**
 * Transcript selection copy, after opencode's TUI (`packages/tui/src/util/selection.ts`): a drag selects, release
 * copies, Ctrl+C copies, Esc clears. This file owns only the cell-to-text mapping; the runtime writes OSC 52.
 *
 * The text a selection covers in the transcript: one line per selected row, the first from the anchor's column and
 * the last through the head's, trailing blanks trimmed. The row grid is the frame the user selected on, so it is what
 * they saw, not a re-render under a later model.
 */
export const selectionText = (screen: Screen, selection: Selection, rect: Rect): string => {
  const order = selectionOrder(selection)
  const right = rect.x + rect.width - 1
  const bottom = rect.y + rect.height - 1
  const fromY = clamp(order.from.y, rect.y, bottom)
  const toY = clamp(order.to.y, rect.y, bottom)
  const lines: Array<string> = []
  for (let y = fromY; y <= toY; y++) {
    const startX = y === order.from.y ? clamp(order.from.x, rect.x, right) : rect.x
    const endX = y === order.to.y ? clamp(order.to.x, rect.x, right) : right
    let line = ''
    for (let x = startX; x <= endX; x++) {
      const char = screen.chars[y * screen.width + x] ?? ''
      if (char !== '') line += char
    }
    lines.push(line.trimEnd())
  }
  return lines.join('\n').trimEnd()
}
