import { Text } from '../render/text.ts'

/**
 * Find inside this thread: one literal, case-insensitive query over the rows the frame draws. It searches what is on the
 * screen, never the whole history, so a folded tool payload or a message the thread has not loaded yet is not a match —
 * the count says how many rows the frame holds, not how many the thread does. Pure text arithmetic: the view owns the
 * colors, `update` owns where the window goes.
 */

/** One drawn row as a query sees it: its key, where it starts in its item, and its own text. */
export interface FindRow {
  readonly itemKey: string
  readonly sourceOffset: number
  readonly text: string
}

/** One occurrence: the row it is drawn on, and the range inside that row's text (UTF-16 offsets, not columns). */
export interface FindMatch {
  readonly itemKey: string
  readonly sourceOffset: number
  readonly start: number
  readonly length: number
}

/** A match as cells on its drawn row: what the view restyles. */
interface FindColumns {
  readonly from: number
  readonly width: number
}

/** How many matches one query may report: past this the bar says so instead of counting forever. */
const limit = 200

const none: ReadonlyArray<FindMatch> = []

/**
 * Every occurrence of `query` in `rows`, top first, then left to right. `\` is a character like any other: this never
 * compiles a pattern, so an agent's text or a regex-looking query cannot throw or backtrack. Case is folded per code
 * unit (`toLowerCase`), so the offsets index the folded text; a rare mapping that changes length (`ß` → `ss`) is the one
 * case where the reported column can be short, never the wrong row.
 */
const matches = (rows: ReadonlyArray<FindRow>, query: string): ReadonlyArray<FindMatch> => {
  if (query === '') return none
  const needle = query.toLowerCase()
  const found: Array<FindMatch> = []
  for (const row of rows) {
    const haystack = row.text.toLowerCase()
    let from = 0
    while (found.length < limit) {
      const at = haystack.indexOf(needle, from)
      if (at === -1) break
      found.push({ itemKey: row.itemKey, sourceOffset: row.sourceOffset, start: at, length: needle.length })
      from = at + needle.length
    }
    if (found.length >= limit) break
  }
  return found
}

/** The match `delta` matches away, wrapping at both ends; `-1` when the query matches nothing. */
const advance = (found: ReadonlyArray<FindMatch>, index: number, delta: number): number => {
  if (found.length === 0) return -1
  const from = index < 0 ? (delta > 0 ? -1 : 0) : index
  return (((from + delta) % found.length) + found.length) % found.length
}

/** The match the reader is on, or none when the query matched nothing (or has not run yet). */
const current = (found: ReadonlyArray<FindMatch>, index: number): FindMatch | undefined => found[index]

/** Where a match sits in the cells of its drawn row: wide graphemes and astral pairs before it are columns, not units. */
const columns = (text: string, match: FindMatch): FindColumns => ({
  from: Text.width(text.slice(0, match.start)),
  width: Text.width(text.slice(match.start, match.start + match.length)),
})

/** What the find bar says: `3/7`, `no match`, or `200+` once a query stops counting. */
const label = (found: ReadonlyArray<FindMatch>, index: number): string => {
  if (found.length === 0) return 'no match'
  const position = index < 0 ? 1 : index + 1
  return found.length >= limit ? `${position}/${limit}+` : `${position}/${found.length}`
}

export class TranscriptFind {
  static readonly none = none
  static readonly limit = limit
  static readonly matches = matches
  static readonly advance = advance
  static readonly current = current
  static readonly columns = columns
  static readonly label = label
}
