import type { TuiColorDepth, LentTuiLoop } from '@notrecode/cli-plugin/tui'
import { Effect } from 'effect'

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
