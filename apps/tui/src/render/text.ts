/** Terminal column widths, grapheme-aware wrapping and truncation. */

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The BMP ranges Unicode 16.0.0 gives `East_Asian_Width` `W` (wide) or `F` (fullwidth), sorted and inclusive: the pairs
 * the binary search below reads. Source: EastAsianWidth-16.0.0.txt, 2024-04-30
 * (https://www.unicode.org/Public/16.0.0/ucd/EastAsianWidth.txt), every `W` or `F` range clipped to U+0000–U+FFFF —
 * the same ranges `test/fixtures/east-asian-width.ts` checks against. `A` (ambiguous) code points are deliberately
 * absent: a terminal in its default setting draws those in one column.
 */
const wideBmpSpans: ReadonlyArray<readonly [start: number, end: number]> = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2630, 0x2637],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x268a, 0x268f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5],
  [0x2ff0, 0x303e],
  [0x3041, 0x3096],
  [0x3099, 0x30ff],
  [0x3105, 0x312f],
  [0x3131, 0x318e],
  [0x3190, 0x31e5],
  [0x31ef, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0xa48c],
  [0xa490, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
]

/** Whether `code` falls inside one of the sorted `wideBmpSpans`, in `log2(59)` comparisons. */
const inWideBmpSpan = (code: number): boolean => {
  let low = 0
  let high = wideBmpSpans.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const [start, end] = wideBmpSpans[middle] ?? [0, 0]
    if (code < start) high = middle - 1
    else if (code > end) low = middle + 1
    else return true
  }
  return false
}

/**
 * Two columns in a terminal: the BMP table above, then the supplementary windows this renderer draws as emoji (their
 * glyphs are two columns wide whatever their code point) and the CJK ideograph planes.
 */
const isWide = (code: number): boolean => {
  if (code < 0x1100) return false
  if (code <= 0xffff) return inWideBmpSpan(code)
  return (code >= 0x1f300 && code <= 0x1f64f) || (code >= 0x1f900 && code <= 0x1f9ff) || (code >= 0x20000 && code <= 0x3fffd)
}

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
