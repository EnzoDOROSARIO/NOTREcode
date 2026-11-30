import { assert, describe, expect, it } from '@effect/vitest'
import { Text } from '../src/render/text.ts'
import { Patch } from '../src/app/diff-content.ts'

/**
 * A diff draws in two columns when the terminal is wide enough (`plans/tui-ux.md`, A15): the removed and the added line of
 * one change share a row, each with its own line number, so a reader sees what replaced what instead of scrolling between
 * two blocks. Below 120 columns the unified lines stay, and `s` in a diff view pins either layout for the session. The
 * frames are the diff's own rows laid out for a 120x40 or an 80x24 terminal: the height decides how many rows a reader
 * sees, never how a row is drawn, so the block is not cut here.
 */

/** One file of a change, small enough to read whole: two context lines around the one line that changed, at lines 9-11. */
const patch = [
  'diff --git a/apps/tui/src/app/view.ts b/apps/tui/src/app/view.ts',
  '--- a/apps/tui/src/app/view.ts',
  '+++ b/apps/tui/src/app/view.ts',
  '@@ -9,3 +9,3 @@',
  ' const before = 1',
  '-const answer = 41',
  '+const answer = 42',
  ' const after = 2',
].join('\n')

/** A change that adds two lines where it removes one: a pair, then the second addition with nothing to pair with. */
const uneven = ['@@ -1,2 +1,3 @@', ' one', '-two', '+TWO', '+three'].join('\n')

/** A line longer than either column, so the layout has to cut it rather than push the divider right. */
const long = ['@@ -1,1 +1,1 @@', `-${'a'.repeat(60)}`, `+${'b'.repeat(60)}`].join('\n')

const rowsAt = (width: number, layout: 'auto' | 'columns' | 'unified' = 'auto', text = patch) => Patch.rows(Patch.lines(text), width, layout)
const frame = (rows: ReadonlyArray<string>) => rows.join('\n')
/** The column the divider sits in, so two rows can be compared for alignment. */
const divider = (row: string) => row.indexOf('│')

describe('the diff side by side', () => {
  it('draws the old and the new line of one change on one row, each with its number, at 120 columns', () => {
    const rows = rowsAt(120)
    assert.lengthOf(rows, Patch.lines(patch).length - 1, 'the changed line and the line it replaced share one row, and nothing else moves')
    // The header lines read whole; the body pairs, so the changed line and the line it replaced are one row.
    assert.strictEqual(rows[3], '@@ -9,3 +9,3 @@')
    const changed = rows.find(row => row.includes('-const answer = 41')) ?? ''
    assert.include(changed, '10 -const answer = 41', 'the removal keeps its own line number')
    assert.include(changed, ' 10 +const answer = 42', 'the addition keeps its own, on the same row')
    assert.strictEqual(divider(changed), divider(rows[4] ?? ''), 'the divider holds one column down the block')
    assert.strictEqual(divider(changed), divider(rows[6] ?? ''))
    // A context line reads the same on either side, both counters moving together.
    const sides = (row: string) => row.split('│').map(side => side.trim())
    assert.deepStrictEqual(sides(rows[4] ?? ''), ['9  const before = 1', '9  const before = 1'])
    assert.deepStrictEqual(sides(rows[6] ?? ''), ['11  const after = 2', '11  const after = 2'])
    for (const row of rows) assert.isAtMost(Text.width(row), 120, `${row} fits the terminal`)
  })

  it('keeps the unified lines below 120 columns, and one row per line there', () => {
    assert.deepStrictEqual(
      rowsAt(119),
      Patch.lines(patch).map(line => line.text),
      'a 119-column terminal keeps the unified view',
    )
    assert.deepStrictEqual(
      rowsAt(80),
      Patch.lines(patch).map(line => line.text),
      'so does an 80-column one',
    )
    assert.deepStrictEqual(
      rowsAt(120, 'unified'),
      Patch.lines(patch).map(line => line.text),
      'and a reader who turned the columns off',
    )
    assert.strictEqual(Patch.columnsFrom, 120)
  })

  it('pairs two rows of 40 columns exactly, so the layout itself is readable at a glance', () => {
    assert.deepStrictEqual(rowsAt(40, 'columns'), [
      'diff --git a/apps/tui/src/app/view.ts b…',
      '--- a/apps/tui/src/app/view.ts',
      '+++ b/apps/tui/src/app/view.ts',
      '@@ -9,3 +9,3 @@',
      ' 9  const before … │  9  const before …',
      '10 -const answer … │ 10 +const answer …',
      '11  const after =… │ 11  const after =…',
    ])
  })

  it('leaves an addition with nothing to pair with empty on the left, never dropping it', () => {
    const rows = rowsAt(120, 'columns', uneven)
    assert.lengthOf(rows, 4, 'the header and the three body lines')
    assert.include(rows[1] ?? '', '1  one')
    assert.strictEqual(rows[1]?.split('│')[1]?.trim(), '1  one', 'a context line on both sides')
    assert.strictEqual(rows[2]?.slice(divider(rows[2] ?? '')).trim(), '│ 2 +TWO', 'the pair of one removal and one addition')
    assert.strictEqual(rows[3]?.slice(0, divider(rows[3] ?? '')).trim(), '', 'nothing was removed for the second addition')
    assert.strictEqual(rows[3]?.split('│')[1]?.trim(), '3 +three', 'and it is still drawn, with its number')
  })

  it('cuts a line longer than its column instead of pushing the divider across the terminal', () => {
    const rows = rowsAt(120, 'columns', long)
    for (const row of rows) assert.isAtMost(Text.width(row), 120)
    assert.lengthOf(rows, 2, 'the header and the one paired row')
    const paired = rows[1] ?? ''
    assert.isBelow(paired.length, 120, 'a 60-column line on each side still fits')
    assert.strictEqual(paired.match(/…/gu)?.length, 2, 'both sides were cut')
    // Each side is half of the 117 columns left beside the divider's three, and the divider follows the left column.
    assert.strictEqual(divider(paired), 59)
  })

  it('toggles the reader preference: follow the width, pin unified, pin columns, back', () => {
    assert.strictEqual(Patch.toggled('auto'), 'unified', 'the first press pins the unified view')
    assert.strictEqual(Patch.toggled('unified'), 'columns', 'the second pins the columns even when narrow')
    assert.strictEqual(Patch.toggled('columns'), 'auto', 'the third follows the width again')
    // A narrow terminal pinned to columns still pairs: the reader asked for it, so the layout gives it.
    assert.deepStrictEqual(rowsAt(80, 'columns').slice(4, 6), [
      ' 9  const before = 1                   │  9  const before = 1',
      '10 -const answer = 41                  │ 10 +const answer = 42',
    ])
  })

  it('draws the frames the order asks for: split at 120x40, unified at 80x24, and pinned back at 120x40', async () => {
    await expect(frame(rowsAt(120))).toMatchFileSnapshot('./__screens__/diff-side-split-120x40.txt')
    await expect(frame(rowsAt(80))).toMatchFileSnapshot('./__screens__/diff-side-unified-80x24.txt')
    await expect(frame(rowsAt(120, 'unified'))).toMatchFileSnapshot('./__screens__/diff-side-toggled-120x40.txt')
  })
})
