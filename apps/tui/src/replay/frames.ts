import { Effect } from 'effect'
import type { Frame } from '../app/view.ts'
import { type Cursor, Paint } from '../render/paint.ts'
import { Canvas, type Screen } from '../render/screen.ts'
import type { ColorDepth } from '../render/style.ts'

/**
 * One drawn frame as a replay declares it: the cells as plain text (what a terminal shows) and the bytes the loop wrote
 * to draw it (a diff against the frame before, which is what makes a replay byte-identical rather than merely equal).
 */
const machineMask = '<machine>'

/**
 * The first answer's receipt names the machine that answered, which is whichever host ran the capture: masked, and the
 * spaces after it widened or narrowed by the difference, so a box's right edge stays in its column on every host.
 */
const maskMachineLine = (line: string): string => {
  const found = /Answered on (\S+) · /u.exec(line)
  const machine = found?.[1]
  if (found === null || machine === undefined || machine === machineMask) return line
  const start = found.index + 'Answered on '.length
  const masked = `${line.slice(0, start)}${machineMask}${line.slice(start + machine.length)}`
  const delta = machineMask.length - machine.length
  const gap = /( *)(?=│)/u.exec(masked.slice(start + machineMask.length))
  if (gap === null) return masked
  const at = start + machineMask.length + gap.index
  const width = Math.max(0, (gap[1] ?? '').length - delta)
  return `${masked.slice(0, at)}${' '.repeat(width)}${masked.slice(at + (gap[1] ?? '').length)}`
}

/**
 * What changes from run to run in a frame, masked so a capture compares byte for byte with a later run: a lease id is
 * random (the chip stays, the id is masked; a test that needs the id reads it from the model), and the receipt's machine
 * is the host's.
 */
export const maskFrameText = (text: string): string =>
  text
    .replace(/pair [0-9a-f]{8}/gu, 'pair <lease>')
    .split('\n')
    .map(maskMachineLine)
    .join('\n')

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
