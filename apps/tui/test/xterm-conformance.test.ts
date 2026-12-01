import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/headless'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Paint } from '../src/render/paint.ts'
import { Canvas, type Screen } from '../src/render/screen.ts'
import { Text } from '../src/render/text.ts'
import { replay } from './harness.ts'

/**
 * The frame bytes go through xterm.js in headless mode — the engine a browser terminal and VS Code run — beside `replay`,
 * this repo's own VT interpreter. `replay` reads only what `paint` emits and measures widths with `Text.graphemeWidth`,
 * so a frame a real emulator draws differently still passed every paint assertion (plans/17 T-TUI1 (b)). The Unicode 11
 * addon is loaded because that is the table terminals use for emoji and CJK widths.
 */

/**
 * What xterm.js draws when it reads `bytes`: the visible grid, one line per row, trailing blanks trimmed the way
 * `Canvas.toPlainText` trims them. `translateToString(true)` is not enough on its own: it trims cells nothing ever
 * wrote, and `paint` writes a run's trailing blanks as spaces, which are invisible but not empty.
 */
const drawn = (bytes: string, grid: { readonly columns: number; readonly rows: number }): Effect.Effect<string> =>
  Effect.promise(
    () =>
      new Promise<string>(resolve => {
        const term = new Terminal({ cols: grid.columns, rows: grid.rows, allowProposedApi: true })
        term.loadAddon(new Unicode11Addon())
        term.unicode.activeVersion = '11'
        term.write(bytes, () => {
          const lines = Array.from({ length: grid.rows }, (_, y) => (term.buffer.active.getLine(y)?.translateToString(true) ?? '').replace(/ +$/u, ''))
          resolve(lines.join('\n'))
          term.dispose()
        })
      }),
  )

/** Where xterm.js left the caret after it read `bytes`, 0-based as `Paint.frame`'s `cursor` is. */
const caret = (bytes: string, grid: { readonly columns: number; readonly rows: number }): Effect.Effect<{ readonly x: number; readonly y: number }> =>
  Effect.promise(
    () =>
      new Promise<{ readonly x: number; readonly y: number }>(resolve => {
        const term = new Terminal({ cols: grid.columns, rows: grid.rows, allowProposedApi: true })
        term.write(bytes, () => {
          resolve({ x: term.buffer.active.cursorX, y: term.buffer.active.cursorY })
          term.dispose()
        })
      }),
  )

const size = { columns: 12, rows: 3 }

const frame = (lines: ReadonlyArray<string>, grid: { readonly columns: number; readonly rows: number } = size): Screen => {
  const screen = Canvas.create(grid.columns, grid.rows)
  lines.forEach((line, y) => Canvas.put(screen, 0, y, line))
  return screen
}

/** The assertion every case makes: xterm.js draws the frame `Canvas.toPlainText` describes, and so does `replay`. */
const conforms = (bytes: string, next: Screen, grid: { readonly columns: number; readonly rows: number } = size) =>
  Effect.gen(function* () {
    const plain = Canvas.toPlainText(next)
    assert.strictEqual(yield* drawn(bytes, grid), plain, 'xterm.js draws the frame the canvas describes')
    assert.strictEqual(replay(bytes, grid), plain, 'replay draws the frame the canvas describes')
  })

describe('a painted frame in xterm.js', () => {
  it.effect('a first frame, at every color depth', () =>
    Effect.forEach(['none', '256', 'truecolor'] as const, depth => {
      const next = frame(['hello', '日本 wide', 'end'])
      return conforms(Paint.frame({ previous: undefined, next, depth, cursor: null }), next)
    }),
  )

  it.effect('a diff repaint leaves the new frame on screen', () => {
    const before = frame(['hello world', 'second', 'third'])
    const after = frame(['hello wOrld', 'second', 'third'])
    const bytes =
      Paint.frame({ previous: undefined, next: before, depth: 'none', cursor: null }) +
      Paint.frame({ previous: before, next: after, depth: 'none', cursor: null, previousCursor: null })
    return conforms(bytes, after)
  })

  it.effect('a wide grapheme whose second cell changed', () => {
    const before = frame(['日本', '', 'end'])
    const after = frame(['日x', '', 'end'])
    const bytes =
      Paint.frame({ previous: undefined, next: before, depth: 'none', cursor: null }) +
      Paint.frame({ previous: before, next: after, depth: 'none', cursor: null, previousCursor: null })
    return conforms(bytes, after)
  })

  // The flag is the one width both sides can measure: `Text.graphemeWidth` gives the whole cluster 1 column, xterm.js
  // draws its two regional indicators as two 1-column cells, and the visible row is the same either way.
  it.effect('emoji with a skin-tone modifier, a combining accent and a flag', () => {
    const next = frame(['👍🏽 ok', 'e\u0301te', '🇫🇷 fr'])
    return conforms(Paint.frame({ previous: undefined, next, depth: 'none', cursor: null }), next)
  })

  it.effect('a full-width row and a truncated wide string', () => {
    const wide = { columns: 40, rows: 2 }
    const next = frame(['─'.repeat(40), Text.truncate('日本語テキスト', 7)], wide)
    return conforms(Paint.frame({ previous: undefined, next, depth: 'none', cursor: null }), next, wide)
  })

  it.effect('the caret lands where the frame put it', () =>
    Effect.gen(function* () {
      const next = frame(['hello', '日本 wide', 'end'])
      const bytes = Paint.frame({ previous: undefined, next, depth: 'truecolor', cursor: { x: 3, y: 1 } })
      assert.deepStrictEqual(yield* caret(bytes, size), { x: 3, y: 1 }, 'xterm.js leaves the caret at the frame cursor')
    }),
  )
})
