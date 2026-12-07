/** Rows as CSV: one line per row, the cells separated by commas. */
export const toCsv = rows => rows.map(row => row.join(',')).join('\n')

/** Rows read back from CSV text. Not implemented yet. */
export const parseCsv = text => {
  throw new Error('TODO: parseCsv')
}
