import type { TuiColorDepth, LentTuiLoop } from '@notrecode/cli-plugin/tui'
import { Effect } from 'effect'

/**
 * One drawn frame as a replay declares it: the cells as plain text (what a terminal shows) and the bytes the loop wrote
 * to draw it (a diff against the frame before, which is what makes a replay byte-identical rather than merely equal).
 */
const machineMask = '<machine>'

/**
 * Lines that name the machine the capture ran on: the first answer's receipt (who answered) and the context column's
 * Where card (`Where · <machine> · <folder>`, where the thread works). The name is whichever host ran the capture, so it
 * is masked, and the spaces after it widened or narrowed by the difference, so a box's right edge stays in its column on
 * every host.
 */
const maskMachineLine = (line: string): string => {
  for (const prefix of ['Answered on ', 'Where · ']) {
    const found = new RegExp(`${prefix.replaceAll(' ', '\\s')}(\\S+) · `, 'u').exec(line)
    const machine = found?.[1]
    if (found === null || machine === undefined || machine === machineMask) continue
    const start = found.index + prefix.length
    const masked = `${line.slice(0, start)}${machineMask}${line.slice(start + machine.length)}`
    const delta = machineMask.length - machine.length
    const gap = /( *)(?=│)/u.exec(masked.slice(start + machineMask.length))
    if (gap === null) return masked
    const at = start + machineMask.length + gap.index
    const width = Math.max(0, (gap[1] ?? '').length - delta)
    return `${masked.slice(0, at)}${' '.repeat(width)}${masked.slice(at + (gap[1] ?? '').length)}`
  }
  return line
}

/**
 * One token of a frame replaced, and the gap before the box's right border moved by the length difference, so the edge
 * keeps its column on every run.
 */
const maskToken = (line: string, pattern: RegExp, replacement: (token: string) => string): string => {
  const found = pattern.exec(line)
  if (found === null) return line
  const token = found[0]
  const masked = `${line.slice(0, found.index)}${replacement(token)}${line.slice(found.index + token.length)}`
  const delta = replacement(token).length - token.length
  if (delta === 0) return masked
  const after = found.index + replacement(token).length
  const gap = /( *)(?=│)/u.exec(masked.slice(after))
  if (gap === null) return masked
  const at = after + gap.index
  const width = Math.max(0, (gap[1] ?? '').length - delta)
  return `${masked.slice(0, at)}${' '.repeat(width)}${masked.slice(at + (gap[1] ?? '').length)}`
}

/**
 * A duration a screen prints for a live row (`running 2s` at one tick, `running 1s` at the next): the width is the
 * evidence, not the count, so every number becomes one digit.
 */
const maskDurationLine = (line: string): string => line.replace(/\b(running|took|waited) (\d+)(?:[.,]\d+)?(ms|s|m|h)\b/gu, '$1 1$3')

/** A temporary folder a test's home created (`notrecode-problems-7Q4GfT`): the name stays, the run's id does not. */
const maskTempFolderLine = (line: string): string =>
  maskToken(line, /notrecode-[a-z][a-z-]*-[A-Za-z0-9]{6}\b/u, token => `${token.slice(0, token.lastIndexOf('-'))}-<id>`)

/**
 * What changes from run to run in a frame, masked so a capture compares byte for byte with a later run: a lease id is
 * random (the chip stays, the id is masked; a test that needs the id reads it from the model), the receipt's machine and
 * the context card's are the host's, a live row's duration is the tick's, and a test home's temporary folder is the run's.
 */
export const maskFrameText = (text: string): string =>
  text
    .replace(/pair [0-9a-f]{8}/gu, 'pair <lease>')
    .split('\n')
    .map(line => maskTempFolderLine(maskDurationLine(maskMachineLine(line))))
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
