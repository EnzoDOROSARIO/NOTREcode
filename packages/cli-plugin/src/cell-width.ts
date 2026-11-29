/* oxlint-disable antislop/no-export-bag -- the cell primitives are one family and each is a pure function of a string: `cellWidth`, `oneLine`, `truncateToWidth`, `padToWidth` and `wrapToWidth` are what the table and its test read, and folding them into a class would only add a level of nesting. */
/**
 * Display cells, not string length. A terminal draws grapheme clusters: `表` and `👩🏽‍💻` each take two cells, `e\u0301` takes
 * one, and a control character takes none. Every width the CLI pads or cuts by goes through here, so a column cannot drift
 * because `string.length` counted a surrogate pair, a combining mark or a zero-width joiner.
 */

/** A code point that draws as two cells: the East Asian wide ranges, and the pictographs a terminal draws double wide. */
const isWide = (code: number): boolean =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0x303e) ||
  (code >= 0x3041 && code <= 0x33ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0xa000 && code <= 0xa4cf) ||
  (code >= 0xa960 && code <= 0xa97f) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe10 && code <= 0xfe19) ||
  (code >= 0xfe30 && code <= 0xfe6f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  (code >= 0xffe0 && code <= 0xffe6) ||
  (code >= 0x1f000 && code <= 0x1f0ff) ||
  (code >= 0x1f300 && code <= 0x1faff) ||
  (code >= 0x20000 && code <= 0x3fffd)

const combining = /^\p{M}$/u
const pictographic = /^\p{Extended_Pictographic}$/u
const skinTone = /^[\u{1f3fb}-\u{1f3ff}]$/u
const regionalIndicator = /^[\u{1f1e6}-\u{1f1ff}]$/u

const ZWJ = '\u200d'
const VARIATION = ['\ufe0e', '\ufe0f']

/**
 * The clusters a terminal draws one after another: a base code point with the marks, variation selectors, skin tones and
 * joined code points that attach to it (`👩🏽‍💻` is one cluster), and a flag's pair of regional indicators.
 */
const graphemes = (text: string): ReadonlyArray<string> => {
  const clusters: Array<string> = []
  let joined = false
  let regionals = 0
  for (const char of text) {
    const last = clusters.at(-1)
    const attaches =
      last !== undefined &&
      (joined || combining.test(char) || char === ZWJ || VARIATION.includes(char) || skinTone.test(char) || (regionalIndicator.test(char) && regionals === 1))
    if (attaches) clusters[clusters.length - 1] = `${last}${char}`
    else clusters.push(char)
    joined = char === ZWJ
    regionals = regionalIndicator.test(char) ? (attaches ? regionals + 1 : 1) : 0
  }
  return clusters
}

/** How many cells one cluster occupies: a joined or pictographic sequence draws one glyph, two cells wide. */
const clusterWidth = (cluster: string): number => {
  const first = [...cluster][0] ?? ''
  if (cluster.includes(ZWJ)) return 2
  if (combining.test(first) || first === ZWJ || VARIATION.includes(first)) return 0
  if (pictographic.test(first) || skinTone.test(first) || regionalIndicator.test(first)) return 2
  const code = first.codePointAt(0) ?? 0
  if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return 0
  return isWide(code) ? 2 : 1
}

/** The cells `text` occupies, which is what a column width, a pad and a cut are counted in. */
export const cellWidth = (text: string): number => graphemes(text).reduce((total, cluster) => total + clusterWidth(cluster), 0)

const ESCAPE = '\u001b'
const BELL = '\u0007'

/** C0 and C1: a terminal acts on these, it does not draw them. */
const isControl = (code: number): boolean => code < 0x20 || (code >= 0x7f && code <= 0x9f)

/**
 * Where the escape sequence starting at `start` ends. A CSI runs until its final byte, an OSC until `BEL` or `ESC \\`, and
 * anything else is the two characters of a one-off escape; an unterminated sequence swallows the rest.
 */
const afterEscape = (text: string, start: number): number => {
  const kind = text[start + 1] ?? ''
  if (kind === '[') {
    let index = start + 2
    while (index < text.length) {
      const code = text.charCodeAt(index)
      index += 1
      if (code >= 0x40 && code <= 0x7e) break
    }
    return index
  }
  if (kind === ']') {
    let index = start + 2
    while (index < text.length) {
      if (text[index] === BELL) return index + 1
      if (text[index] === ESCAPE && text[index + 1] === '\\') return index + 2
      index += 1
    }
    return text.length
  }
  return Math.min(text.length, start + 2)
}

/**
 * A human label on one line: an ANSI sequence is presentation and a control character (a newline in a title, a bell) is a
 * break, never part of the text a column lays out. Payloads and JSON fields are not labels and do not come through here.
 */
export const oneLine = (text: string): string => {
  let plain = ''
  let index = 0
  while (index < text.length) {
    if (text[index] === ESCAPE) {
      plain += ' '
      index = afterEscape(text, index)
      continue
    }
    plain += isControl(text.codePointAt(index) ?? 0) ? ' ' : text[index]
    index += 1
  }
  return plain.replace(/ {2,}/gu, ' ').trim()
}

/** `text` cut to `width` cells at a cluster boundary; `…` marks the cut, so a reader knows something is missing. */
export const truncateToWidth = (text: string, width: number): string => {
  if (width <= 0) return ''
  if (cellWidth(text) <= width) return text
  let kept = ''
  let used = 0
  for (const cluster of graphemes(text)) {
    const cells = clusterWidth(cluster)
    if (used + cells > width - 1) break
    kept += cluster
    used += cells
  }
  return `${kept.trimEnd()}…`
}

/** `text` padded to `width` cells, on the side its column declares. */
export const padToWidth = (text: string, width: number, align: 'left' | 'right'): string => {
  const blank = ' '.repeat(Math.max(0, width - cellWidth(text)))
  return align === 'right' ? `${blank}${text}` : `${text}${blank}`
}

/**
 * `text` broken into lines of at most `width` cells at its spaces. A token wider than the line keeps its own line rather
 * than being split, so an identifier or a copyable command stays whole.
 */
export const wrapToWidth = (text: string, width: number): ReadonlyArray<string> => {
  if (width <= 0) return [text]
  const lines: Array<string> = []
  let current = ''
  for (const word of text.split(' ')) {
    if (current === '') {
      current = word
      continue
    }
    if (cellWidth(`${current} ${word}`) <= width) {
      current = `${current} ${word}`
      continue
    }
    lines.push(current)
    current = word
  }
  lines.push(current)
  return lines
}
