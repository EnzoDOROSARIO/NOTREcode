import { Option, Schema } from 'effect'
import { Text } from '../render/text.ts'
import { type PatchLine, Patch } from './diff-content.ts'
import type { Model, Overlay } from './model.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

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
const plainRows = (text: string, width: number): ReadonlyArray<ResultRow> =>
  jsonRows(text, width) ?? Text.wrap(text, width).map(row => ({ text: row, kind: 'text' }))

/** The deepest level drawn in full: a node at this level or deeper folds into its own one-line summary. */
const foldDepth = 3
/** A string too long for the view keeps a head and says how long it was; its quotes and note take this many columns. */
const lengthNote = 16
/** How many results keep their rows, so a scroll or a repaint never parses the same payload twice. */
const kept = 8

/** A decoded value the parser kept as an object, so its keys hold JSON again. */
const isObject = (value: unknown): value is { readonly [key: string]: Schema.Json } => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A decoded value the inspector draws as a tree: an object or an array, never a scalar. */
const isTree = (value: unknown): value is ReadonlyArray<Schema.Json> | { readonly [key: string]: Schema.Json } => Array.isArray(value) || isObject(value)

/** The size line: bytes below a kilobyte, then kilobytes to one decimal. */
const sizeOf = (text: string): string => {
  const bytes = new TextEncoder().encode(text).length
  return bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} kB`
}

/**
 * A string's own line: the whole of it while the view holds it, else the head the view can hold inside the quotes, then
 * the length it really had. A cut string is never silently short: the count says what is missing.
 */
const cutString = (value: string, width: number): string => {
  if (value.length <= width) return JSON.stringify(value)
  const head = JSON.stringify(value.slice(0, Math.max(1, width - lengthNote))).slice(0, -1)
  return `${head}…" (${value.length} chars)`
}

/** A node too deep to draw: what it holds and how much. */
const foldedLine = (value: ReadonlyArray<Schema.Json> | { readonly [key: string]: Schema.Json }): string => {
  if (Array.isArray(value)) return `[…${TextKit.plural({ count: value.length, one: 'item' })}]`
  const keys = Object.keys(value).length
  return `{…${TextKit.plural({ count: keys, one: 'key' })}}`
}

/** A leaf's own line: a string cut to its head, everything else as JSON writes it. */
const leafLine = (value: Schema.Json, width: number): string => (typeof value === 'string' ? cutString(value, width) : JSON.stringify(value))

/** A collection at its own indentation, each entry ending in `,` but the last. */
const collection = (open: string, close: string, children: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => [
  open,
  ...children.flatMap((child, index) => child.map((line, row) => `  ${line}${index < children.length - 1 && row === child.length - 1 ? ',' : ''}`)),
  close,
]

/** One value's lines, relative to the column its key or its collection leaves it at. */
const jsonLines = (value: Schema.Json, depth: number, width: number): ReadonlyArray<string> => {
  if (isObject(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return ['{}']
    if (depth >= foldDepth) return [foldedLine(value)]
    return collection(
      '{',
      '}',
      entries.map(([key, entry]) => {
        const child = jsonLines(entry, depth + 1, width)
        return [`${JSON.stringify(key)}: ${child[0]}`, ...child.slice(1)]
      }),
    )
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return ['[]']
    if (depth >= foldDepth) return [foldedLine(value)]
    return collection(
      '[',
      ']',
      value.map(item => jsonLines(item, depth + 1, width)),
    )
  }
  return [leafLine(value, width)]
}

/** What a payload was read as: its rows, or `null` when it is not a JSON object or array. */
const parsed = new Map<string, ReadonlyArray<ResultRow> | null>()
const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/**
 * The rows of a tool result that is JSON (`plans/work/dogfood-x26.md`), or `null` when the text is not one: a log, a
 * bare number and a sentence keep the rendering they had. A result is drawn again on every frame — after a scroll, a
 * poll, a resize — so the cache keeps its rows by payload and width, and one result is parsed once. A nested answer
 * reads at a glance: two levels draw in full and the third folds to its own size.
 */
const jsonRows = (text: string, width: number): ReadonlyArray<ResultRow> | null => {
  const key = `${width}\u0000${text}`
  const keptRows = parsed.get(key)
  if (keptRows !== undefined) return keptRows
  let rows: ReadonlyArray<ResultRow> | null = null
  const value = Option.getOrUndefined(decodeJsonText(text))
  if (value !== undefined && isTree(value)) {
    rows = [`json · ${sizeOf(text)}`, ...jsonLines(value, 1, width)].flatMap(line => Text.wrap(line, width)).map(row => ({ text: row, kind: 'text' as const }))
  }
  if (parsed.size >= kept) {
    const oldest = parsed.keys().next()
    if (!oldest.done) parsed.delete(oldest.value)
  }
  parsed.set(key, rows)
  return rows
}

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
  static readonly json = jsonRows
}
