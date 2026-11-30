import { assert, describe, it } from '@effect/vitest'
import { Paint } from '../src/render/paint.ts'
import { Canvas, type Screen } from '../src/render/screen.ts'
import { Colors, plain, type Style } from '../src/render/style.ts'
import { Text } from '../src/render/text.ts'
import { replay } from './harness.ts'

/**
 * A wide grapheme is one canvas unit: its lead cell and the continuation after it. Painting over either half must not
 * leave the other half behind, or the terminal shows half a glyph and everything drawn after it lands one column off.
 */

const columns = 16
const rows = 2

const glyph: Style = { bold: true, bg: Colors.rgb('#303030') }
const highlight: Style = { inverse: true }

const canvas = (draw: (screen: Screen) => void): Screen => {
  const screen = Canvas.create(columns, rows)
  Canvas.put(screen, 0, 0, 'abcdefgh')
  Canvas.put(screen, 4, 0, '界', glyph)
  draw(screen)
  return screen
}

/** A line's cells in terminal columns: a wide grapheme takes its cell and the one after, where the floor paints ''. */
const cells = (line: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const grapheme of Text.graphemes(line)) {
    out.push(grapheme)
    if (Text.graphemeWidth(grapheme) === 2) out.push('')
  }
  return out
}

/** What the terminal shows after `previous` was on screen and `next` was painted as a diff over it. */
const painted = (previous: Screen, next: Screen): ReadonlyArray<string> =>
  cells(
    replay(
      Paint.frame({ previous: undefined, next: previous, depth: 'none', cursor: null }) +
        Paint.frame({ previous, next, depth: 'none', cursor: null, previousCursor: null }),
      { columns: next.width, rows: next.height },
    ).split('\n')[0] ?? '',
  )

describe('wide overwrite', () => {
  it('filling only the continuation blanks the lead too, and the ASCII after it keeps its column', () => {
    const before = canvas(() => {})
    const after = canvas(screen => Canvas.fill(screen, { x: 5, y: 0, width: 1, height: 1 }, highlight))
    assert.strictEqual(Canvas.toPlainText(before).split('\n')[0], 'abcd界gh', 'the glyph covers columns 4 and 5, which join to no character')
    assert.strictEqual(after.chars[4], ' ', 'the lead half cannot stay behind')
    assert.strictEqual(after.chars[5], ' ')
    assert.strictEqual(after.chars[3], 'd', 'an unrelated cell is not blanked')
    assert.strictEqual(after.chars[6], 'g')
    assert.deepStrictEqual(after.styles[4], glyph, 'the blanked neighbour keeps its own style')
    assert.deepStrictEqual(after.styles[5], highlight)
    assert.deepStrictEqual(after.styles[3], plain)
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd  gh')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[1], '', 'the other row is untouched')
  })

  it('the painted diff leaves the next ASCII cell in its original column', () => {
    const before = canvas(() => {})
    const after = canvas(screen => Canvas.fill(screen, { x: 5, y: 0, width: 1, height: 1 }, highlight))
    const shown = painted(before, after)
    assert.strictEqual(shown[4], ' ', 'no half glyph survives on screen')
    assert.strictEqual(shown[5], ' ')
    assert.strictEqual(shown[6], 'g', 'g stays in column 6')
    assert.strictEqual(shown[7], 'h')
  })

  it('filling only the lead blanks the continuation, leaving no leadless cell', () => {
    const after = canvas(screen => Canvas.fill(screen, { x: 4, y: 0, width: 1, height: 1 }, highlight))
    assert.strictEqual(after.chars[4], ' ')
    assert.strictEqual(after.chars[5], ' ', 'a continuation with no lead is not a cell the diff can paint')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd  gh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[3], 'd')
    assert.deepStrictEqual(shown.slice(4, 6), [' ', ' '])
    assert.strictEqual(shown[6], 'g')
  })

  it('narrow text over the lead does not leave the continuation behind', () => {
    const after = canvas(screen => Canvas.put(screen, 4, 0, 'X'))
    assert.strictEqual(after.chars[4], 'X')
    assert.strictEqual(after.chars[5], ' ')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcdX gh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[5], ' ', 'the terminal has no second cell of a glyph that is gone')
    assert.strictEqual(shown[6], 'g')
  })

  it('narrow text over the continuation blanks the lead first', () => {
    const after = canvas(screen => Canvas.put(screen, 5, 0, 'X'))
    assert.strictEqual(after.chars[4], ' ', 'the glyph is cleared before the covering cell is painted')
    assert.strictEqual(after.chars[5], 'X')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd Xgh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[4], ' ')
    assert.strictEqual(shown[5], 'X')
    assert.strictEqual(shown[6], 'g')
  })

  it('a wide grapheme started left of the first column paints no leadless continuation', () => {
    const screen = Canvas.create(columns, rows)
    Canvas.put(screen, -1, 0, '界ab')
    assert.strictEqual(screen.chars[0], ' ', 'column 0 is not the continuation of a column -1 lead')
    assert.strictEqual(screen.chars[1], 'a')
    assert.strictEqual(screen.chars[2], 'b')
  })
})
