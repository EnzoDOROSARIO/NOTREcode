import { assert, describe, it } from '@effect/vitest'
import { cellWidth, oneLine, truncateToWidth, wrapToWidth } from '../../../packages/cli-plugin/src/cell-width.ts'
import { type TableColumn, table } from '../../../packages/cli-plugin/src/table.ts'

/**
 * A terminal cell is a grapheme, and a wide grapheme takes two of them. The `Table` text path padded by `string.length`, so
 * a title holding `表`, `e\u0301` or `👩🏽‍💻` started its next column in a different place and a 100-character title printed
 * 141 cells into a 80-cell terminal. The bounded table lays cells out in display cells, cuts prose with `…`, right-aligns a
 * declared number and stacks the rows when no honest column layout fits, keeping every id and command whole.
 *
 * The modules are imported by path: `@notrecode/cli-plugin` exports no `table` subpath yet, and the package manifest belongs
 * to the integrator wiring the generated CLI adapter (OO2's `Own:` list leaves it out).
 */
describe('cell widths', () => {
  it('counts grapheme clusters: wide and joined sequences take two cells, a combining mark none', () => {
    assert.strictEqual(cellWidth('ab'), 2)
    assert.strictEqual(cellWidth('表'), 2)
    assert.strictEqual(cellWidth('e\u0301'), 1)
    assert.strictEqual(cellWidth('👩🏽‍💻'), 2)
    assert.strictEqual(cellWidth('🇫🇷'), 2)
    assert.strictEqual(cellWidth(''), 0)
  })

  it('puts a human label on one line: an ANSI sequence and a control character are presentation, not text', () => {
    assert.strictEqual(oneLine('\u001b[31mred\u001b[0m'), 'red')
    assert.strictEqual(oneLine('first\nsecond'), 'first second')
    assert.strictEqual(oneLine('  spaced\tout  '), 'spaced out')
  })

  it('cuts at a cluster boundary and marks the cut, never splitting a wide cluster in half', () => {
    assert.strictEqual(truncateToWidth('abc', 5), 'abc')
    assert.strictEqual(truncateToWidth('abcdef', 4), 'abc…')
    assert.strictEqual(truncateToWidth('a表b', 3), 'a…')
    assert.strictEqual(truncateToWidth('abc', 1), '…')
    assert.strictEqual(truncateToWidth('abc', 0), '')
  })

  it('wraps prose at its spaces and keeps a token wider than the line whole', () => {
    assert.deepStrictEqual(wrapToWidth('one two three', 7), ['one two', 'three'])
    assert.deepStrictEqual(wrapToWidth('a'.repeat(12) + ' ok', 5), ['a'.repeat(12), 'ok'])
    assert.deepStrictEqual(wrapToWidth('', 5), [''])
  })
})

describe('a bounded table', () => {
  const columns: ReadonlyArray<TableColumn> = [
    { label: 'id', kind: 'id' },
    { label: 'title', kind: 'text' },
    { label: 'n', kind: 'number' },
  ]
  const rows = [
    { id: 'a'.repeat(36), title: 'x'.repeat(100), n: 1 },
    { id: 'b'.repeat(36), title: '表', n: 22 },
    { id: 'c'.repeat(36), title: 'e\u0301', n: 333 },
    { id: 'd'.repeat(36), title: '👩🏽‍💻', n: 4444 },
    { id: 'e'.repeat(36), title: 'first\nsecond', n: 55555 },
    { id: 'f'.repeat(36), title: '\u001b[31mred\u001b[0m', n: 6 },
  ]
  const lines = table({ columns, rows: rows.map(row => [row.id, row.title, row.n]), width: 80 })

  it('keeps every line inside the width it was given, measured in cells', () => {
    assert.deepStrictEqual(
      lines.filter(line => cellWidth(line) > 80),
      [],
      lines.join('\n'),
    )
  })

  it('keeps one row per input row: a newline or an escape in a title cannot break the layout', () => {
    assert.strictEqual(lines.length, rows.length + 1)
    assert.deepStrictEqual(
      lines.filter(line => line.includes('\u001b')),
      [],
      lines.join('\n'),
    )
  })

  it('keeps every id whole, and cuts the prose beside it with a marker', () => {
    for (const [index, row] of rows.entries()) {
      const line = lines[index + 1] ?? ''
      assert.isTrue(line.startsWith(`${row.id}  `), line)
      assert.notInclude(line, 'x'.repeat(100))
    }
    assert.isTrue((lines[1] ?? '').includes('…'), lines.join('\n'))
    // One row per line, and the number column begins where the header's does: the title cell was padded in cells, not
    // in string length, whatever the title was drawn as.
    const header = lines[0] ?? ''
    const column = cellWidth(header.slice(0, -1))
    assert.deepStrictEqual(
      rows.map((row, index) => cellWidth((lines[index + 1] ?? '').slice(0, -String(row.n).length)) === column),
      rows.map(() => true),
      lines.join('\n'),
    )
  })

  it('right-aligns a declared number and starts the next column in one place', () => {
    const numbered = table({
      columns: [{ label: 'n', kind: 'number' }, 'name'],
      rows: [
        [7, 'apple'],
        [1234, 'kiwi'],
      ],
      width: 80,
    })
    assert.deepStrictEqual(numbered, ['   n  name', '   7  apple', '1234  kiwi'])
  })

  it('stacks the rows when no honest column layout fits, wrapping prose and keeping an id or a command copyable', () => {
    const id = 'f'.repeat(36)
    const command = 'notre threads show --limit 1 --json'
    const stacked = table({
      columns: [{ label: 'id', kind: 'id' }, { label: 'command', kind: 'id' }, { label: 'title' }],
      rows: [[id, command, 'a title that has more words than the terminal line holds']],
      width: 24,
    })
    assert.deepStrictEqual(
      stacked.filter(line => !line.includes(id) && !line.includes(command) && cellWidth(line) > 24),
      [],
      stacked.join('\n'),
    )
    assert.strictEqual(stacked.filter(line => line.includes(id)).length, 1)
    assert.strictEqual(stacked.filter(line => line.includes(command)).length, 1)
    assert.isTrue(
      stacked
        .map(line => line.trim())
        .join(' ')
        .includes('more words than the terminal line holds'),
      stacked.join('\n'),
    )
    assert.strictEqual(stacked[0], `id       ${id}`)
  })

  it('prints nothing when there is nothing to print', () => {
    assert.deepStrictEqual(table({ columns: ['id'], rows: [], width: 80 }), [])
    assert.deepStrictEqual(table({ columns: [], rows: [['x']], width: 80 }), [])
  })
})
