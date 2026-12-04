/**
 * One terminal selection on its way to the composer: bounded text and the 1-based lines it covers. Ported from dshfiles'
 * `sidebar-terminal` (`src/native/client/excerpt.ts`, MIT): same bound, same trimming, same last-row rule.
 */
export interface TerminalExcerpt {
  readonly text: string
  readonly firstLine: number
  readonly lastLine: number
}

/** The longest excerpt kept whole (the annotations' quote limit); a longer selection keeps its head and ends with `…`. */
export const maxExcerptChars = 4_000

/** The emulator surface one selection needs; xterm's `Terminal` satisfies it. */
export interface SelectionSource {
  readonly hasSelection: () => boolean
  readonly getSelection: () => string
  readonly getSelectionPosition: () =>
    | { readonly start: { readonly x: number; readonly y: number }; readonly end: { readonly x: number; readonly y: number } }
    | undefined
}

const trimTrailingWhitespace = (text: string): string => text.replace(/[ \t]+$/gmu, '').trimEnd()

const bound = (text: string): string => {
  if (text.length <= maxExcerptChars) return text
  const head = text.slice(0, maxExcerptChars - 1)
  // Never leave half a surrogate pair, which would draw as a replacement glyph.
  const whole = /[\uD800-\uDBFF]$/u.test(head) ? head.slice(0, -1) : head
  return `${whole}…`
}

/** `Terminal 12` for one line, `Terminal 12-14` for a range. */
export const excerptLabel = (excerpt: TerminalExcerpt): string =>
  excerpt.firstLine === excerpt.lastLine ? `Terminal ${String(excerpt.firstLine)}` : `Terminal ${String(excerpt.firstLine)}-${String(excerpt.lastLine)}`

/** The current selection as an excerpt, or `undefined` while nothing printable is selected. */
export const excerptOf = (source: SelectionSource): TerminalExcerpt | undefined => {
  if (!source.hasSelection()) return undefined
  const position = source.getSelectionPosition()
  if (position === undefined) return undefined
  const text = bound(trimTrailingWhitespace(source.getSelection()))
  if (text === '') return undefined
  // A selection that ends at column 0 of the next row (a drag past the last visible row) does not include that row.
  const last = position.end.x === 0 && position.end.y > position.start.y ? position.end.y - 1 : position.end.y
  return { text, firstLine: position.start.y + 1, lastLine: last + 1 }
}
