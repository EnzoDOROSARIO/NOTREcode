#!/bin/sh
# Reference solution: RFC 4180 writer and parser, CRLF rows, no trailing newline.
cat > src/csv.js <<'JS'
const cellOf = value => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** Rows as CSV: CRLF between rows, a quoted cell only when it needs quoting. */
export const toCsv = rows => rows.map(row => row.map(cellOf).join(',')).join('\r\n')

/** Rows read back from CSV text: the inverse of `toCsv`, for the subset it writes. */
export const parseCsv = text => {
  if (text === '') return []
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const endRow = () => {
    row.push(cell)
    rows.push(row)
    row = []
    cell = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (char === '"') quoted = false
      else cell += char
      continue
    }
    if (char === '"' && cell === '') {
      quoted = true
      continue
    }
    if (char === ',') {
      row.push(cell)
      cell = ''
      continue
    }
    if (char === '\r' && text[index + 1] === '\n') {
      endRow()
      index += 1
      continue
    }
    if (char === '\n') {
      endRow()
      continue
    }
    cell += char
  }
  if (cell !== '' || row.length > 0) endRow()
  return rows
}
JS
