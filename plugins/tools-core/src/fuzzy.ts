// Ported from apps/web/src/web/fuzzy.ts (this repository, MIT): the composer's file completion ranks as the palettes do.

/** A subsequence match of `query` in `text`, scored so adjacent and word-start matches win. */
const scoreOf = (query: string, text: string): number | null => {
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  if (needle === '') return 0
  let from = 0
  let score = 0
  let previous = -2
  for (const character of needle) {
    const index = haystack.indexOf(character, from)
    if (index < 0) return null
    score += 1
    if (index === previous + 1) score += 4
    if (index === 0 || /\W/u.test(haystack.charAt(index - 1))) score += 8
    previous = index
    from = index + 1
  }
  return score
}

/**
 * Fuzzy ranking over the strings themselves: what a completion list needs from one call. Two matches that score the
 * same put the shorter path first, so \`@composer/men\` offers \`src/composer/menu.tsx\` before the longer name beside it.
 */
export class Fuzzy {
  /** Every text that matches `query`, best first; an empty query keeps the input order. */
  static readonly rank = (texts: ReadonlyArray<string>, query: string): ReadonlyArray<string> => {
    const needle = query.trim()
    if (needle === '') return texts
    return texts
      .flatMap((text, index) => {
        const score = scoreOf(needle, text)
        return score === null ? [] : [{ text, index, score }]
      })
      .sort((left, right) => right.score - left.score || left.text.length - right.text.length || left.index - right.index)
      .map(entry => entry.text)
  }
}
