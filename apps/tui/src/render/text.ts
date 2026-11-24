/** Terminal column widths, grapheme-aware wrapping and truncation. */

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

/** Columns one grapheme takes: 0 for control and combining-only clusters, 2 for wide (CJK, emoji), else 1. */
const graphemeWidth = (grapheme: string): number => {
  const code = grapheme.codePointAt(0) ?? 0
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0
  if (code >= 0x300 && code <= 0x36f) return 0
  if (grapheme.includes('\u{fe0f}')) return 2
  return isWide(code) ? 2 : 1
}

const graphemes = (text: string): ReadonlyArray<string> => {
  // ASCII fast path: most of a coding transcript is ASCII, and the segmenter is the slow part of a frame.
  if (/^[\x20-\x7e]*$/u.test(text)) return text.split('')
  return Array.from(segmenter.segment(text), segment => segment.segment)
}

const textWidth = (text: string): number => {
  if (/^[\x20-\x7e]*$/u.test(text)) return text.length
  let width = 0
  for (const grapheme of graphemes(text)) width += graphemeWidth(grapheme)
  return width
}

/** Cuts `text` to `width` columns, ending with `…` when something was cut. */
const truncate = (text: string, width: number): string => {
  if (width <= 0) return ''
  if (textWidth(text) <= width) return text
  let out = ''
  let used = 0
  for (const grapheme of graphemes(text)) {
    const next = graphemeWidth(grapheme)
    if (used + next > width - 1) break
    out += grapheme
    used += next
  }
  return `${out}…`
}

/** Pads with spaces (or cuts with `…`) to exactly `width` columns. */
const fit = (text: string, width: number): string => {
  const cut = truncate(text, width)
  return cut + ' '.repeat(Math.max(0, width - textWidth(cut)))
}

const hardBreak = (word: string, width: number): ReadonlyArray<string> => {
  const pieces: Array<string> = []
  let current = ''
  let used = 0
  for (const grapheme of graphemes(word)) {
    const next = graphemeWidth(grapheme)
    if (used + next > width && current !== '') {
      pieces.push(current)
      current = ''
      used = 0
    }
    current += grapheme
    used += next
  }
  if (current !== '') pieces.push(current)
  return pieces
}

/**
 * Word-wraps one paragraph (no newlines) to `width` columns. Runs of spaces collapse at line breaks only; a word wider
 * than the line is broken at the column. Leading indentation is kept on the first line.
 */
const wrapLine = (line: string, width: number): ReadonlyArray<string> => {
  if (textWidth(line) <= width) return [line]
  const out: Array<string> = []
  let current = ''
  let used = 0
  for (const token of line.split(/(\s+)/u)) {
    if (token === '') continue
    const tokenWidth = textWidth(token)
    if (/^\s+$/u.test(token)) {
      if (used + tokenWidth <= width) {
        current += token
        used += tokenWidth
      }
      continue
    }
    if (used + tokenWidth <= width) {
      current += token
      used += tokenWidth
      continue
    }
    if (current.trim() !== '') out.push(current.trimEnd())
    current = ''
    used = 0
    if (tokenWidth > width) {
      const pieces = hardBreak(token, width)
      out.push(...pieces.slice(0, -1))
      current = pieces.at(-1) ?? ''
      used = textWidth(current)
      continue
    }
    current = token
    used = tokenWidth
  }
  if (current !== '' || out.length === 0) out.push(current.trimEnd())
  return out
}

/** Wraps text with newlines to `width` columns; every input line yields at least one output line. */
const wrap = (text: string, width: number): ReadonlyArray<string> => {
  const safe = Math.max(1, width)
  return text.split('\n').flatMap(line => wrapLine(line.replace(/\t/gu, '  '), safe))
}

/** Terminal column widths, grapheme-aware wrapping and truncation. */
export class Text {
  static readonly graphemeWidth = graphemeWidth
  static readonly graphemes = graphemes
  static readonly width = textWidth
  static readonly truncate = truncate
  static readonly fit = fit
  static readonly wrap = wrap
}
