/**
 * The vocabulary every `mao` command draws its human output with: a key/value block, a status word, an empty state, a
 * relative age and an error block. Pure text in, pure text out — nothing here reads a stream, a setting or a clock, so
 * the same command line prints the same characters in a test, a pipe and a terminal, and `--json` never comes from here.
 *
 * The width rules are the terminal's, not the string's: a grapheme is the unit, a wide (CJK, emoji) grapheme takes two
 * columns and a combining mark takes none. They are the rules `apps/tui/src/render/text.ts` already applies to its own
 * frames (O2 moves both into one module; until then this keeps the copy a package may import, since a package cannot
 * depend on an app).
 */

/** A row of the block a command prints for one subject (`home    /tmp/home`). */
export interface KeyValue {
  readonly key: string
  /**
   * The value as the read handed it over. `null`, `undefined` and the empty string mean the read filled nothing — a
   * plugin that is off, a field the server does not serve — and the row is left out rather than printed blank.
   */
  readonly value: string | null | undefined
}

/** The one command (and, optionally, what it is for) an empty state or a failure offers next. */
interface NextAction {
  readonly command: string
  readonly why?: string
}

/** What a command says when it has nothing to list: what is empty, where, and the one command that fills it. */
export interface EmptyState {
  readonly subject: string
  /** The scope the subject is empty in, in the reader's words (`in /tmp/project`), never an id alone. */
  readonly scope?: string
  readonly next: NextAction
}

/** The two lines a person reads after a failure. `CliFailure` satisfies it as it is. */
export interface ErrorBlock {
  readonly message: string
  readonly hint: string
}

/** What a state means, never how it looks: the word carries the meaning and the glyph and colour only repeat it. */
export type StatusRole = 'ok' | 'warning' | 'error' | 'info' | 'idle'

interface StatusLabelOptions {
  /** Default on: `✓ ok`. A surface with no room for a glyph reads `ok`. */
  readonly glyph?: boolean
  /** Default off: colour is an addition a pipe, `NO_COLOR` and `--no-color` take away without changing the text. */
  readonly color?: boolean
  /**
   * The surface's own word for the state (`ready`, `needs setup`), when the role's name is not what the reader should
   * see: the role still decides the glyph and the colour, so the styling and the meaning never disagree.
   */
  readonly word?: string
}

interface KeyValueOptions {
  /** The columns the block may use. Omitted, a value takes the room it needs. */
  readonly width?: number
  /** What every line starts with, so the block sits under a heading. */
  readonly indent?: string
  /**
   * At least this wide for the key column. Omitted, a block aligns on its own widest key; a screen printing several
   * blocks under one another passes the widest key of all of them, so the values start in one column.
   */
  readonly column?: number
}

interface RelativeAge {
  /** The instant the reader's clock reads, in epoch milliseconds. */
  readonly now: number
  /** The stamp being aged; absent means the read filled no time. */
  readonly at: number | null | undefined
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const isWide = (code: number): boolean =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0x303e) ||
  (code >= 0x3041 && code <= 0x33ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0xa000 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe4f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  (code >= 0xffe0 && code <= 0xffe6) ||
  (code >= 0x1f300 && code <= 0x1f64f) ||
  (code >= 0x1f900 && code <= 0x1f9ff) ||
  (code >= 0x20000 && code <= 0x3fffd)

const graphemes = (text: string): ReadonlyArray<string> => {
  // ASCII fast path: most of what a command prints is ASCII, and the segmenter is the slow part of a row.
  if (/^[\x20-\x7e]*$/u.test(text)) return text.split('')
  return Array.from(segmenter.segment(text), segment => segment.segment)
}

const graphemeCells = (grapheme: string): number => {
  const code = grapheme.codePointAt(0) ?? 0
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0
  if (code >= 0x300 && code <= 0x36f) return 0
  if (grapheme.includes('\u{fe0f}')) return 2
  return isWide(code) ? 2 : 1
}

/** The columns a string takes on a terminal, which is not the length it reports. */
const cellWidth = (text: string): number => {
  if (/^[\x20-\x7e]*$/u.test(text)) return text.length
  let width = 0
  for (const grapheme of graphemes(text)) width += graphemeCells(grapheme)
  return width
}

/** Cuts a value at a column boundary: pieces that rejoin to the input, so wrapping never loses a character. */
const hardBreak = (text: string, width: number): ReadonlyArray<string> => {
  const pieces: Array<string> = []
  let current = ''
  let used = 0
  for (const grapheme of graphemes(text)) {
    const cells = graphemeCells(grapheme)
    if (used + cells > width && current !== '') {
      pieces.push(current)
      current = ''
      used = 0
    }
    current += grapheme
    used += cells
  }
  if (current !== '') pieces.push(current)
  return pieces
}

/**
 * Wraps one value to `width` columns: at a space when there is one, at the column otherwise, so a path, an id or a URL
 * is shown whole on the next line instead of being cut with an ellipsis.
 */
const wrap = (text: string, width: number): ReadonlyArray<string> => {
  if (text === '') return ['']
  if (cellWidth(text) <= width) return [text]
  const lines: Array<string> = []
  let current = ''
  let used = 0
  for (const token of text.split(/(\s+)/u)) {
    if (token === '') continue
    const cells = cellWidth(token)
    if (/^\s+$/u.test(token)) {
      if (used + cells <= width) {
        current += token
        used += cells
      }
      continue
    }
    if (used + cells <= width) {
      current += token
      used += cells
      continue
    }
    if (current.trimEnd() !== '') lines.push(current.trimEnd())
    current = ''
    used = 0
    if (cells > width) {
      const pieces = hardBreak(token, width)
      lines.push(...pieces.slice(0, -1))
      current = pieces.at(-1) ?? ''
      used = cellWidth(current)
      continue
    }
    current = token
    used = cells
  }
  if (current !== '') lines.push(current.trimEnd())
  return lines
}

/**
 * The block a command prints for one subject: keys in one column, values in the next, a value wider than the room it
 * has wrapped under its own column. A row whose value the read did not fill is left out, so a block never claims a
 * field it does not have.
 */
const keyValues = (rows: ReadonlyArray<KeyValue>, options: KeyValueOptions = {}): ReadonlyArray<string> => {
  const indent = options.indent ?? ''
  const kept = rows.filter(row => row.value !== null && row.value !== undefined && row.value !== '')
  if (kept.length === 0) return []
  const column = Math.max(options.column ?? 0, ...kept.map(row => cellWidth(row.key)))
  const lines: Array<string> = []
  for (const row of kept) {
    const head = `${indent}${row.key}${' '.repeat(column - cellWidth(row.key) + 1)}`
    const room = options.width === undefined ? Number.POSITIVE_INFINITY : Math.max(1, options.width - cellWidth(head))
    const parts = wrap(row.value ?? '', room)
    lines.push(`${head}${parts[0] ?? ''}`)
    for (const part of parts.slice(1)) lines.push(`${indent}${' '.repeat(column + 1)}${part}`)
  }
  return lines
}

const glyphs = { ok: '✓', warning: '!', error: '✗', info: '›', idle: '·' } satisfies Record<StatusRole, string>

const colors = { ok: 32, warning: 33, error: 31, info: 36, idle: 2 } satisfies Record<StatusRole, number>

/**
 * One state as a person reads it: a visible word, and the glyph and colour that repeat it. Every surface gets the word,
 * so a pipe, a `NO_COLOR` terminal or a font without the glyph loses the styling and nothing else.
 */
const statusLabel = (role: StatusRole, options: StatusLabelOptions = {}): string => {
  const word = (options.glyph ?? true) ? `${glyphs[role]} ${options.word ?? role}` : (options.word ?? role)
  return options.color === true ? `\u001b[${colors[role]}m${word}\u001b[0m` : word
}

/** What an installation that holds nothing says: what is empty, where, and the one command that fills it. */
const emptyState = (state: EmptyState): ReadonlyArray<string> => {
  const scope = state.scope === undefined || state.scope === '' ? state.subject : `${state.subject} ${state.scope}`
  const why = state.next.why === undefined || state.next.why === '' ? '' : ` — ${state.next.why}`
  return [scope, `next: ${state.next.command}${why}`]
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/**
 * How old a stamp reads in a list row: `now`, `5m ago`, `3h ago`, `2d ago`, then the date (`Nov 22`), which is absolute
 * and takes no `ago`. A stamp the read did not fill is `unknown` — never a `0s ago` that claims it just happened — and a
 * stamp in the future is clock skew, which reads `now`.
 */
const relativeAge = (options: RelativeAge): string => {
  const { at } = options
  if (at === null || at === undefined || !Number.isFinite(at) || !Number.isFinite(options.now)) return 'unknown'
  const seconds = Math.floor((options.now - at) / 1_000)
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  const date = new Date(at)
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`
}

/**
 * The two lines a failure prints on stderr: what went wrong, and the one thing to do about it. The same pair `mao` prints
 * today, so a command, the REPL and a contributed plugin share one renderer instead of three copies.
 */
const errorBlock = (error: ErrorBlock): ReadonlyArray<string> => [`error: ${error.message}`, `hint: ${error.hint}`]

export const presentation = { cellWidth, emptyState, errorBlock, keyValues, relativeAge, statusLabel }
