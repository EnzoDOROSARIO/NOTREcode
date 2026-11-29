import { cellWidth, oneLine, padToWidth, truncateToWidth, wrapToWidth } from './cell-width.ts'

/**
 * A bounded table: laid out in the cells a terminal actually has, never in `string.length`. Columns keep their identity
 * (an id, a copyable command) whole and right-align a declared number; prose that does not fit is cut with `…`, and when
 * even that will not fit the rows are stacked as `label  value` pairs with the prose wrapped, so nothing is lost and every
 * id is still there to copy. The caller owns the width (the terminal's, or `80` when nothing asked for a terminal) and the
 * data; this module only decides where a cell goes.
 */

/** What one column holds, and therefore how it may be laid out. */
type ColumnKind = 'text' | 'id' | 'number'

export interface TableColumn {
  readonly label: string
  /** `text` is prose: it truncates with `…` and wraps when stacked. `id` and `number` are never cut. Default `text`. */
  readonly kind?: ColumnKind
}

export interface TableOptions {
  readonly columns: ReadonlyArray<TableColumn | string>
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>
  /** Cells the terminal has, the whole line's budget. */
  readonly width: number
  /** Blank cells between two columns. Two reads as a table without a rule drawn in it. */
  readonly gap?: number
}

/** A prose column narrowed below this reads better stacked than cut: `…` alone says nothing. */
const readable = 8

const text = (value: string | number | null | undefined): string => (value === null || value === undefined ? '' : oneLine(String(value)))

const alignOf = (column: TableColumn): 'left' | 'right' => (column.kind === 'number' ? 'right' : 'left')

const columnOf = (column: TableColumn | string): TableColumn => (typeof column === 'string' ? { label: column } : column)

/**
 * Each column's width, natural first and then narrowed until the line fits: only prose gives up cells, one cell at a time
 * from the widest prose column, so an id or a number is never the column that paid.
 */
const widthsFor = (natural: ReadonlyArray<number>, columns: ReadonlyArray<TableColumn>, budget: number): ReadonlyArray<number> | undefined => {
  const widths = [...natural]
  const total = () => widths.reduce((sum, width) => sum + width, 0)
  while (total() > budget) {
    const prose = widths
      .map((width, index) => ({ width, index }))
      .filter(
        ({ index }) => columns[index]?.kind !== 'id' && columns[index]?.kind !== 'number' && (widths[index] ?? 0) > Math.min(natural[index] ?? 0, readable),
      )
      .toSorted((left, right) => right.width - left.width)
    const widest = prose[0]
    if (widest === undefined) return undefined
    widths[widest.index] = (widths[widest.index] ?? 0) - 1
  }
  return widths
}

const rowLine = (cells: ReadonlyArray<string>, widths: ReadonlyArray<number>, columns: ReadonlyArray<TableColumn>, gap: string): string =>
  cells
    .map((cell, index) => (index === cells.length - 1 ? cell : padToWidth(cell, widths[index] ?? 0, alignOf(columns[index] ?? { label: '' }))))
    .join(gap)
    .trimEnd()

/**
 * The fallback when no honest column layout fits: one `label  value` block per row, the value wrapped under its own start
 * so a long prose cell loses nothing and an id or a command keeps its line whole.
 */
const stacked = (cells: ReadonlyArray<ReadonlyArray<string>>, columns: ReadonlyArray<TableColumn>, width: number, gap: number): ReadonlyArray<string> => {
  const labelWidth = columns.reduce((widest, column) => Math.max(widest, cellWidth(column.label)), 0)
  const indent = ' '.repeat(labelWidth + gap)
  const valueWidth = Math.max(readable, width - labelWidth - gap)
  return cells.flatMap(row => {
    const lines = row.flatMap((cell, index) => {
      const column = columns[index] ?? { label: '' }
      const label = padToWidth(column.label, labelWidth, 'left') + ' '.repeat(gap)
      const wrapped = column.kind === 'id' || cellWidth(cell) <= valueWidth ? [cell] : wrapToWidth(cell, valueWidth)
      return wrapped.map((part, position) => (position === 0 ? `${label}${part}` : `${indent}${part}`).trimEnd())
    })
    return lines
  })
}

/** The rows of a table as lines, laid out in the cells a terminal has: a padded header, then a line per row. */
export const table = (options: TableOptions): ReadonlyArray<string> => {
  const columns = options.columns.map(columnOf).map(column => ({ ...column, label: oneLine(column.label) }))
  const gap = options.gap ?? 2
  const cells = options.rows.map(row => columns.map((_, index) => text(row[index])))
  if (columns.length === 0 || cells.length === 0) return []
  const budget = Math.max(readable, options.width - gap * (columns.length - 1))
  const natural = columns.map((column, index) => Math.max(cellWidth(column.label), ...cells.map(row => cellWidth(row[index] ?? ''))))
  const widths = widthsFor(natural, columns, budget)
  if (widths === undefined) return stacked(cells, columns, options.width, gap)
  const laid = (row: ReadonlyArray<string>) => row.map((cell, index) => (columns[index]?.kind === 'text' ? truncateToWidth(cell, widths[index] ?? 0) : cell))
  const header = rowLine(
    columns.map((column, index) => truncateToWidth(column.label, widths[index] ?? 0)),
    widths,
    columns,
    ' '.repeat(gap),
  )
  return [header, ...cells.map(row => rowLine(laid(row), widths, columns, ' '.repeat(gap)))]
}
