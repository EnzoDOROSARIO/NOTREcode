import { assert, describe, it } from '@effect/vitest'
import { markdownLines } from '../src/app/markdown.ts'
import { darkTheme, monoTheme, type Theme } from '../src/app/theme.ts'

/** The rows a Markdown source draws, one string per terminal row. */
const draw = (source: string, width: number, theme: Theme = darkTheme): ReadonlyArray<string> =>
  markdownLines(source, width, theme).map(line => line.spans.map(span => span.text).join(''))

/** A GFM table written the way a model writes one: a header row, an alignment row, then body rows. */
const table = (header: string, align: string, rows: ReadonlyArray<string>): string => [header, align, ...rows].join('\n')

describe('markdown tables', () => {
  it('aligns a three-column table under a header rule', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 80), ['Name │ Kind │ Notes', '─────┼──────┼────────────', 'a    │ fast │ ok', 'bb   │ slow │ still going'])
  })

  it('honors the alignment row: left, center and right', () => {
    const source = table('| left | mid | right |', '| :--- | :-: | ---: |', ['| a | b | c |', '| dd | ee | ff |'])
    assert.deepStrictEqual(draw(source, 80), ['left │ mid │ right', '─────┼─────┼──────', 'a    │  b  │     c', 'dd   │ ee  │    ff'])
  })

  it('draws the box in ASCII when the theme has no color', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 80, monoTheme), ['Name | Kind | Notes', '-----+------+------------', 'a    | fast | ok', 'bb   | slow | still going'])
  })

  it('shrinks the widest column with an ellipsis instead of wrapping a row', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    const rows = draw(source, 20)
    assert.deepStrictEqual(rows, ['Name │ Kind │ Notes', '─────┼──────┼───────', 'a    │ fast │ ok', 'bb   │ slow │ still…'])
    for (const row of rows) assert.isAtMost(row.length, 20, 'every row fits the width')
  })

  it('measures a cell in terminal columns, so a wide character counts twice', () => {
    const source = table('| lang | sample |', '| --- | --- |', ['| ja | 日本語 |'])
    assert.deepStrictEqual(draw(source, 80), ['lang │ sample', '─────┼───────', 'ja   │ 日本語'])
    assert.deepStrictEqual(draw(source, 11), ['lang │ sam…', '─────┼─────', 'ja   │ 日…'])
  })

  it('falls back to one key: value block per row when no shrink is sane', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 12), ['Name: a', 'Kind: fast', 'Notes: ok', '', 'Name: bb', 'Kind: slow', 'Notes: stil…'])
  })
})
