import type { Screen } from './screen.ts'
import { type ColorDepth, Colors } from './style.ts'

/** Where the terminal cursor shows after a frame (the composer's caret), or hidden. */
export type Cursor = { readonly x: number; readonly y: number } | null

const esc = '\u001b['
const move = (x: number, y: number) => `${esc}${y + 1};${x + 1}H`

/**
 * The kitty keyboard protocol (progressive enhancement flag 1: disambiguate escape codes) and xterm's
 * modifyOtherKeys level 2. Terminals that do not support one ignore its request; the decoder reads both forms and the
 * legacy sequences (`input/raw.ts`). Kitty: `CSI > 1 u` pushes the flag, `CSI < u` pops it.
 */
const keyboardEnter = `${esc}>1u${esc}>4;2m`
const keyboardExit = `${esc}<u${esc}>4;0m`

/** Alternate screen, hidden cursor, bracketed paste, the keyboard protocols, and SGR mouse reporting when asked. */
const enterSequence = (options: { readonly mouse: boolean }): string =>
  `${esc}?1049h${esc}?25l${esc}?2004h${keyboardEnter}${options.mouse ? `${esc}?1000h${esc}?1002h${esc}?1006h` : ''}${esc}2J`

/**
 * Undoes `enterSequence`: the shell gets its screen, cursor and modes back. The leading `?2026l` ends a synchronized
 * update teardown did not open: a frame brackets itself in mode 2026 in one write, but a write that stopped between the
 * two bytes leaves it open, and a terminal holds everything after it until the reset arrives.
 */
const exitSequence = (options: { readonly mouse: boolean }): string =>
  `${esc}?2026l${keyboardExit}${options.mouse ? `${esc}?1006l${esc}?1002l${esc}?1000l` : ''}${esc}?2004l${esc}0m${esc}?25h${esc}?1049l`

/** Unchanged cells shorter than this between two changed runs are rewritten instead of paying a cursor move. */
const mergeGap = 4

const changed = (previous: Screen, next: Screen, index: number) => previous.chars[index] !== next.chars[index] || previous.keys[index] !== next.keys[index]

/**
 * The bytes that turn `previous` into `next` on a terminal: only changed cell runs, each after one cursor move, SGR
 * re-emitted only where the style changes, the whole frame in one synchronized update (DEC mode 2026) so it never
 * tears. Without a previous frame of the same size it is a full repaint. Empty when nothing changed.
 */
const paint = (options: {
  readonly previous: Screen | undefined
  readonly next: Screen
  readonly depth: ColorDepth
  readonly cursor: Cursor
  readonly previousCursor?: Cursor
}): string => {
  const next = options.next
  const previous =
    options.previous !== undefined && options.previous.width === next.width && options.previous.height === next.height ? options.previous : undefined
  let out = previous === undefined ? `${esc}0m${esc}2J` : ''
  let currentKey: string | null = null
  let wrote = false

  for (let y = 0; y < next.height; y++) {
    const row = y * next.width
    let x = 0
    while (x < next.width) {
      if (previous !== undefined && !changed(previous, next, row + x)) {
        x++
        continue
      }
      // A run starts on a lead cell: a changed continuation cell redraws its wide grapheme.
      let start = x
      if (next.chars[row + start] === '' && start > 0) start--
      let end = x
      let probe = x + 1
      while (probe < next.width) {
        if (previous === undefined || changed(previous, next, row + probe)) {
          end = probe
          probe++
          continue
        }
        let gap = probe
        while (gap < next.width && gap - end <= mergeGap && previous !== undefined && !changed(previous, next, row + gap)) gap++
        if (gap < next.width && gap - end <= mergeGap) {
          end = gap
          probe = gap + 1
          continue
        }
        break
      }
      out += move(start, y)
      for (let column = start; column <= end; column++) {
        const char = next.chars[row + column] ?? ' '
        if (char === '') continue
        const key = next.keys[row + column] ?? ''
        if (key !== currentKey) {
          out += Colors.sgr(next.styles[row + column] ?? {}, options.depth)
          currentKey = key
        }
        out += char
      }
      wrote = true
      x = end + 1
    }
  }

  const cursor = options.cursor
  const cursorMoved =
    previous === undefined ||
    (cursor === null) !== (options.previousCursor === null || options.previousCursor === undefined) ||
    (cursor !== null && (options.previousCursor?.x !== cursor.x || options.previousCursor.y !== cursor.y))
  if (!wrote && !cursorMoved) return ''
  if (wrote) out += `${esc}0m`
  out += cursor === null ? `${esc}?25l` : `${move(cursor.x, cursor.y)}${esc}?25h`
  // The caret hides while cells are written, so a terminal without mode 2026 does not show it jumping around.
  return `${esc}?2026h${wrote ? `${esc}?25l` : ''}${out}${esc}?2026l`
}

/** An OSC 52 clipboard write (`ESC ] 52 ; c ; base64 BEL`): the terminal copies the selected text itself. */
const copySequence = (text: string): string => `\u001b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`

/** The bytes a terminal receives: entering and leaving full-screen mode, each frame as a diff, and a clipboard copy. */
export class Paint {
  static readonly enter = enterSequence
  static readonly exit = exitSequence
  static readonly frame = paint
  static readonly copy = copySequence
}
