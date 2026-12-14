import type { TuiColorDepth, LentTuiLoop } from '@notrecode/cli-plugin/tui'
import { Effect } from 'effect'

/**
 * One drawn frame as a replay declares it: the cells as plain text (what a terminal shows) and the bytes the loop wrote
 * to draw it (a diff against the frame before, which is what makes a replay byte-identical rather than merely equal).
 */

export interface TuiFrame {
  readonly index: number
  readonly width: number
  readonly height: number
  readonly text: string
  readonly bytes: string
}

/**
 * Draws frames the way the TUI runtime does — the loop's own painter, diffing each screen against the one before — so a
 * replay's bytes are the bytes a terminal would have received, numbered in the order they were drawn.
 */
export const makeFramePainter = (options: { readonly loop: LentTuiLoop; readonly depth: TuiColorDepth }) => {
  const painter = options.loop.painter(options.depth)
  let drawn = 0
  return {
    paint: (frame: Parameters<ReturnType<LentTuiLoop['painter']>['paint']>[0]) =>
      Effect.sync(() => {
        const painted = painter.paint(frame)
        const capture: TuiFrame = { index: drawn, width: painted.width, height: painted.height, text: painted.text, bytes: painted.bytes }
        drawn += 1
        return capture
      }),
  }
}
