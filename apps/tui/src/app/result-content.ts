import { Text } from '../render/text.ts'
import { type PatchLine, Patch } from './diff-content.ts'
import type { Model, Overlay } from './model.ts'

/** A drawn row and the kind of patch line it belongs to, so a patch reads the same without color. */
export interface ResultRow {
  readonly text: string
  readonly kind: PatchLine['kind'] | 'text'
}

/** The rows of a typed payload, each keeping the kind of the line it starts in (a `+++` path reads as a file). */
const resultRows = (lines: ReadonlyArray<PatchLine>, width: number): ReadonlyArray<ResultRow> => {
  const head = lines.findIndex(line => line.kind !== 'context' || line.text === '')
  return lines.flatMap((line, index): ReadonlyArray<ResultRow> => {
    // Before the patch there is prose (a commit message, a count line): it keeps its columns and reads as text.
    const glyph = head !== -1 && index < head ? '' : Patch.glyph(line)
    // A line that already starts with a sign (`diff --git`, a hunk header) gets no glyph of its own.
    const text = glyph === ' ' || line.text === '' ? line.text : `${glyph}${line.text}`
    if (text === '') return [{ text: '', kind: 'text' }]
    const kind = index < head ? 'text' : line.kind
    return Text.wrap(text, width).map((row, wrapped) => ({ text: row, kind: wrapped === 0 ? kind : 'context' }))
  })
}

/** The rows a hunk jump moves between: every header of the wrapped view. */
const hunkRows = (rows: ReadonlyArray<ResultRow>): ReadonlyArray<number> => rows.flatMap((row, index) => (row.kind === 'hunk' ? [index] : []))

/** The first row a following log shows: its newest lines, a full screen of them. */
const tail = (rows: number, height: number): number => Math.max(0, rows - height)

/** The first row a scroll move shows, clamped so the view never runs past its last full screen. */
const scrolled = (rows: number, scroll: number, delta: number, height: number): number => Math.min(Math.max(0, scroll + delta), Math.max(0, rows - height))

/** The hunk a jump lands on: the next header after `at`, else the first; the previous one before it, else the last. */
const hunkTarget = (rows: ReadonlyArray<number>, at: number, direction: 1 | -1): number | undefined => {
  if (rows.length === 0) return undefined
  if (direction === 1) return rows.find(row => row > at) ?? rows[0]
  return [...rows].reverse().find(row => row < at) ?? rows[rows.length - 1]
}

/**
 * Why a copy cannot run, with the way out; `null` when it can. The payload itself is copied, never the screen's cells: a
 * long command wraps across rows, and the payload keeps its one line.
 */
const copyRefusal = (text: string): string | null => (text.trim() === '' ? 'nothing to copy: the result is empty.' : null)

/**
 * Why following a live log cannot be toggled: only an operation that re-reads itself (`pollMs`) has newer lines. Any
 * other result says so rather than pretending to follow a value it will never read again.
 */
const followRefusal = (pollMs: number): string | null => (pollMs > 0 ? null : 'only a live log follows: this result stays as it was read.')

/**
 * The rows a result draws into and the rows it holds, as `view` draws them: the overlay is 90 columns wide at most (the
 * terminal less 4), its border and one column of margin on each side take four, and its height leaves a row of margin.
 */
const resultRowsOf = (model: Model, overlay: Extract<Overlay, { _tag: 'OpResult' }>) => {
  const width = Math.max(1, Math.min(90, model.width - 4) - 4)
  const height = Math.max(1, Math.min(model.height - 3, model.height - 3) - 2)
  // A patch screen says so (`ScreenSpec.action.patch`), and only its rows are typed: a log that quotes `@@` stays a log.
  return { rows: overlay.patch ? resultRows(Patch.lines(overlay.text), width) : plainRows(overlay.text, width), height }
}

/** The rows of a result that is not a patch: wrapped lines, no glyph and no diff color. */
const plainRows = (text: string, width: number): ReadonlyArray<ResultRow> => Text.wrap(text, width).map(row => ({ text: row, kind: 'text' }))

/**
 * A result's payload as the inspect view reads it: the rows it wraps into, the ones a hunk jump lands on, where a scroll
 * or a following log starts, and why copying or following cannot run. The text is the operation's own, never the cells.
 */
export class Results {
  static readonly rows = resultRows
  static readonly layout = resultRowsOf
  static readonly hunks = hunkRows
  static readonly tail = tail
  static readonly scrolled = scrolled
  static readonly hunkTarget = hunkTarget
  static readonly copyRefusal = copyRefusal
  static readonly followRefusal = followRefusal
}
