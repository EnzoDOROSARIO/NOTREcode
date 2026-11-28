import { Effect } from 'effect'
import type { Frame } from '../app/view.ts'
import { type Cursor, Paint } from '../render/paint.ts'
import { Canvas, type Screen } from '../render/screen.ts'
import type { ColorDepth } from '../render/style.ts'

/**
 * One drawn frame as a replay declares it: the cells as plain text (what a terminal shows) and the bytes the loop wrote
 * to draw it (a diff against the frame before, which is what makes a replay byte-identical rather than merely equal).
 */
/**
 * A lease id is random, so a frame that shows one cannot be compared byte for byte with a later run: a capture keeps the
 * chip and masks the id, and a test that needs the id itself reads it from the model.
 */
export const maskLease = (text: string): string => text.replace(/pair [0-9a-f]{8}/gu, 'pair <lease>')

export interface TuiFrame {
  readonly index: number
  readonly width: number
  readonly height: number
  readonly text: string
  readonly bytes: string
}

/**
 * Draws frames the way `runtime.ts` does — the same `Paint.frame`, the same previous-screen diffing — so a replay's
 * bytes are the bytes a terminal would have received. A frame of another size is a full repaint, as `Paint.frame` itself
 * decides: a resize can reflow every cell, so nothing may be trusted from the frame before it.
 */
export const makeFramePainter = (options: { readonly depth: ColorDepth }) => {
  let previous: Screen | undefined
  let previousCursor: Cursor = null
  let drawn = 0
  return {
    paint: (frame: Frame) =>
      Effect.sync(() => {
        const bytes = Paint.frame({ previous, next: frame.screen, depth: options.depth, cursor: frame.cursor, previousCursor })
        previous = frame.screen
        previousCursor = frame.cursor
        const capture: TuiFrame = {
          index: drawn,
          width: frame.screen.width,
          height: frame.screen.height,
          text: Canvas.toPlainText(frame.screen),
          bytes,
        }
        drawn += 1
        return capture
      }),
  }
}
