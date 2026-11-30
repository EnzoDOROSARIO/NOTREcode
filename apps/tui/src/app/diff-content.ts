import { Text } from '../render/text.ts'

/** One line of a unified patch, classified for its coloring, its glyph and what a hunk jump lands on. */
export interface PatchLine {
  readonly text: string
  /** `file`: a `---` or `+++` path, `hunk`: an `@@` header, `add`/`remove`/`context`: a diff body line, `tail`: the patch's end marker. */
  readonly kind: 'file' | 'hunk' | 'add' | 'remove' | 'context' | 'tail'
}

const pathMarker = /\+\+\+ |--- (?:a|b)\//

/**
 * A text's lines read as a unified patch where they are one. Colored by kind, never by position: a line starting with
 * `+` is an addition only inside the patch, because a log or a list of names also starts with one.
 */
const readLines = (text: string): ReadonlyArray<PatchLine> => {
  const lines = text.split('\n')
  const first = lines.findIndex(line => line.startsWith('@@') || pathMarker.test(line) || line === '---' || line === '+++')
  return lines.map((line, index) => ({ text: line, kind: kindOf(line, index, first === -1 ? undefined : first) }))
}

const kindOf = (line: string, index: number, patchStart: number | undefined): PatchLine['kind'] => {
  if (patchStart === undefined || index < patchStart) return 'context'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('diff ') || line.startsWith('+++ ') || line.startsWith('--- ')) return 'file'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'remove'
  if (line.startsWith('\\')) return 'tail'
  return 'context'
}

/**
 * The glyph a line shows before its text: the sign a diff reader scans for, never color alone. A line that already starts
 * with its sign (`+added`, `@@ -1 +1 @@`) gets none; the file headers get `#`, and the rest a blank for their column.
 */
const glyphOf = (line: PatchLine): string => {
  switch (line.kind) {
    case 'file':
      return line.text.startsWith('diff ') ? ' ' : '#'
    case 'context':
      return ' '
    case 'tail':
      return '\\'
    case 'add':
    case 'remove':
    case 'hunk':
      return ''
  }
}

/** One side of a laid-out row: its line number, the sign a reader scans for, and the line's text without that sign. */
interface Cell {
  readonly number: number
  readonly sign: ' ' | '+' | '-'
  readonly text: string
}

/** A row of a laid-out diff: a header across the width, or the two sides of a body row, either of which can be empty. */
type Row = { readonly _tag: 'line'; readonly line: PatchLine } | { readonly _tag: 'row'; readonly left: Cell | null; readonly right: Cell | null }

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u

/** A body line's text without its sign, which the layout draws in its own column. */
const bodyOf = (line: string) => (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') ? line.slice(1) : line)

/**
 * The patch's lines grouped for reading down two columns: a context line is one row with both counters, and the removals
 * and additions of one change block pair up in the order they were written, so the line that replaced another sits beside
 * it. An unpaired line keeps its row with the other side empty, so nothing is dropped.
 */
const groupedRows = (lines: ReadonlyArray<PatchLine>): ReadonlyArray<Row> => {
  const rows: Array<Row> = []
  let oldNumber = 0
  let newNumber = 0
  let inHunk = false
  let removed: Array<Cell> = []
  let added: Array<Cell> = []
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index++)
      rows.push({ _tag: 'row', left: removed[index] ?? null, right: added[index] ?? null })
    removed = []
    added = []
  }
  for (const line of lines) {
    const header = hunkHeader.exec(line.text)
    // A hunk header starts the body's numbering: its two starts, then one counter each way.
    if (line.kind === 'hunk' && header !== null) {
      flush()
      oldNumber = Number(header[1])
      newNumber = Number(header[2])
      inHunk = true
      rows.push({ _tag: 'line', line })
      continue
    }
    // Anything that is not a body line of a numbered hunk reads whole: file headers, prose before the patch, the end marker.
    if (!inHunk || line.kind === 'file' || line.kind === 'hunk' || line.kind === 'tail') {
      flush()
      inHunk = false
      rows.push({ _tag: 'line', line })
      continue
    }
    if (line.kind === 'add') {
      added.push({ number: newNumber, sign: '+', text: bodyOf(line.text) })
      newNumber += 1
      continue
    }
    if (line.kind === 'remove') {
      removed.push({ number: oldNumber, sign: '-', text: bodyOf(line.text) })
      oldNumber += 1
      continue
    }
    // A context line moves both counters and reads the same on either side.
    flush()
    rows.push({
      _tag: 'row',
      left: { number: oldNumber, sign: ' ', text: bodyOf(line.text) },
      right: { number: newNumber, sign: ' ', text: bodyOf(line.text) },
    })
    oldNumber += 1
    newNumber += 1
  }
  flush()
  return rows
}

/** The width a cell takes: room for its number, its space, its sign and its text. */
const cellWidth = (numberWidth: number, textWidth: number) => numberWidth + 2 + textWidth

/** One side of a row, padded to the column so the two sides of every row line up; an absent side is blank. */
const drawCell = (cell: Cell | null, numberWidth: number, textWidth: number) =>
  cell === null ? ' '.repeat(cellWidth(numberWidth, textWidth)) : `${String(cell.number).padStart(numberWidth)} ${cell.sign}${Text.fit(cell.text, textWidth)}`

/** The number column's width: the widest line number the patch reaches, so a hunk deep in a file stays aligned. */
const numberWidthOf = (rows: ReadonlyArray<Row>): number => {
  const numbers = rows.flatMap(row => (row._tag === 'line' ? [] : [row.left?.number ?? 0, row.right?.number ?? 0]))
  return Math.max(1, ...numbers.map(number => String(number).length))
}

/** The width at which a diff gains from two columns: 120 columns leaves each side of a patch wider than a phone. */
const columnsFrom = 120

/** The rows a diff draws at `width`: one column, or two with the numbers and the changed lines paired. */
const rowsOf = (lines: ReadonlyArray<PatchLine>, width: number, layout: 'auto' | 'columns' | 'unified' = 'auto'): ReadonlyArray<string> => {
  const columns = layout === 'columns' || (layout === 'auto' && width >= columnsFrom)
  const rows = groupedRows(lines)
  if (!columns) return lines.map(line => Text.fit(line.text, width).trimEnd())
  const numberWidth = numberWidthOf(rows)
  // The divider takes three columns (` │ `), and each side gets what is left: two equal columns read as a pair.
  const side = Math.max(cellWidth(numberWidth, 1), Math.floor((width - 3) / 2))
  const textWidth = Math.max(1, side - numberWidth - 2)
  return rows.flatMap(row =>
    row._tag === 'line'
      ? [Text.fit(row.line.text, width).trimEnd()]
      : [`${drawCell(row.left, numberWidth, textWidth)} │ ${drawCell(row.right, numberWidth, textWidth)}`.trimEnd()],
  )
}

/** The layout a reader's preference gives next, as `s` cycles it: follow the width, pin one column, pin two, back. */
const toggled = (layout: 'auto' | 'columns' | 'unified'): 'auto' | 'columns' | 'unified' =>
  layout === 'auto' ? 'unified' : layout === 'unified' ? 'columns' : 'auto'

/**
 * The line count, additions and removals of a typed patch: the inspect view's header, read from the decoded lines rather
 * than from the text again.
 */
const summaryOf = (lines: ReadonlyArray<PatchLine>) => ({
  lines: lines.length,
  added: lines.filter(line => line.kind === 'add').length,
  removed: lines.filter(line => line.kind === 'remove').length,
  hunks: lines.filter(line => line.kind === 'hunk').length,
})

/**
 * A unified patch, read rather than sniffed: its lines are a patch when it has a hunk or a file header. A wide terminal
 * draws it in two columns with the two numbers and the changed lines paired; `s` in a diff view pins either layout for the
 * session, and below `columnsFrom` columns the unified lines stay one row each either way.
 */
export class Patch {
  static readonly lines = readLines
  static readonly glyph = glyphOf
  static readonly summary = summaryOf
  static readonly columnsFrom = columnsFrom
  static readonly rows = rowsOf
  static readonly toggled = toggled
}
