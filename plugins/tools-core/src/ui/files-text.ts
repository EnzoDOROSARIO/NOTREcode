/**
 * The Files panel's text work, kept pure so a test reads it without a page: where a search matches in the open file, and
 * how one line's highlighted tokens split around those matches.
 */

/** One match of the find box: its line (1-based) and its character range on that line. */
export interface Match {
  readonly line: number
  readonly start: number
  readonly end: number
}

/** Matches a find counts at most; past that it says so, as VS Code's "1 of 9999+" does. */
export const matchLimit = 5000

/** Every case-insensitive occurrence of `query` in `text`, line by line, in reading order; none for an empty query. */
export const findMatches = (input: { readonly text: string; readonly query: string }): ReadonlyArray<Match> => {
  const needle = input.query.toLowerCase()
  if (needle === '') return []
  const found: Array<Match> = []
  const lines = input.text.split('\n')
  for (const [index, line] of lines.entries()) {
    const haystack = line.toLowerCase()
    let from = haystack.indexOf(needle)
    while (from !== -1 && found.length < matchLimit) {
      found.push({ line: index + 1, start: from, end: from + needle.length })
      from = haystack.indexOf(needle, from + needle.length)
    }
    if (found.length >= matchLimit) break
  }
  return found
}

/** A run of one line's text: its highlighter tone (null for plain) and, when a match covers it, which match. */
export interface Piece<T> {
  readonly text: string
  readonly tone: T | null
  /** The index of the match (in the file's match list) this run belongs to; null outside every match. */
  readonly match: number | null
}

/**
 * One line's tokens cut at the edges of the matches on it, so a match draws as a mark over the colours without losing
 * them. `ranges` are this line's matches with their index in the whole file's list.
 */
export const splitPieces = <T>(input: {
  readonly tokens: ReadonlyArray<{ readonly text: string; readonly tone: T | null }>
  readonly ranges: ReadonlyArray<{ readonly start: number; readonly end: number; readonly index: number }>
}): ReadonlyArray<Piece<T>> => {
  if (input.ranges.length === 0) return input.tokens.map(token => ({ text: token.text, tone: token.tone, match: null }))
  const cuts = [...new Set(input.ranges.flatMap(range => [range.start, range.end]))]
  const pieces: Array<Piece<T>> = []
  let offset = 0
  for (const token of input.tokens) {
    const end = offset + token.text.length
    const inside = cuts.filter(cut => cut > offset && cut < end)
    const edges = [offset, ...inside, end]
    for (const [at, from] of edges.slice(0, -1).entries()) {
      const to = edges[at + 1] ?? end
      const range = input.ranges.find(each => from >= each.start && to <= each.end)
      pieces.push({ text: token.text.slice(from - offset, to - offset), tone: token.tone, match: range?.index ?? null })
    }
    offset = end
  }
  return pieces
}
