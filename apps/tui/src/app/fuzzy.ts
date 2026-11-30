// Ported from apps/web/src/web/fuzzy.ts (this repository, MIT): the palette and pickers rank as the web palette does.

/** A match of `query` in `text`: its score, and the index of the character each query character landed on. */
interface Match {
  readonly score: number
  readonly positions: ReadonlyArray<number>
}

/** A subsequence match of `query` in `text`, scored so adjacent and word-start matches win, or null when none. */
const matchOf = (query: string, text: string): Match | null => {
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  if (needle === '') return { score: 0, positions: [] }
  const positions: Array<number> = []
  let from = 0
  let score = 0
  let previous = -2
  for (const character of needle) {
    const index = haystack.indexOf(character, from)
    if (index < 0) return null
    positions.push(index)
    score += 1
    if (index === previous + 1) score += 4
    if (index === 0 || /\W/u.test(haystack.charAt(index - 1))) score += 8
    previous = index
    from = index + 1
  }
  return { score, positions }
}

const scoreOf = (query: string, text: string): number | null => matchOf(query, text)?.score ?? null

/**
 * The positions of a match: what a row draws as the letters that made it match. `fuzzyRank` and `rankByLabel` stay
 * functions because five call sites rank rows without ever drawing them.
 */
export class Fuzzy {
  /**
   * Where each character of `query` landed in `text`, in order, or null when `text` does not contain the query as a
   * subsequence.
   */
  static readonly positions = (query: string, text: string): ReadonlyArray<number> | null => matchOf(query.trim(), text)?.positions ?? null
}

/** The items whose text fuzzy-matches `query`, best match first; the input order holds for an empty query. */
export const fuzzyRank = <Item>(items: ReadonlyArray<Item>, query: string, textOf: (item: Item) => string): ReadonlyArray<Item> => {
  if (query.trim() === '') return items
  return items
    .flatMap((item, index) => {
      const score = scoreOf(query.trim(), textOf(item))
      return score === null ? [] : [{ item, index, score }]
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(entry => entry.item)
}

/**
 * Typed names win over loose matches: an exact label first, then labels starting with the query, then labels containing
 * it, then the other fuzzy matches of `textOf` (which must contain the label). `runs.kinds` finds `runs.kinds`, not a
 * longer fuzzy hit. Inside a tier the better score wins, then the shorter label: `/pl` finds `plan` before `plugins`,
 * because a short name that starts with what was typed is closer than a long one that does.
 */
export const rankByLabel = <Item>(
  items: ReadonlyArray<Item>,
  query: string,
  labelOf: (item: Item) => string,
  textOf: (item: Item) => string,
): ReadonlyArray<Item> => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return items
  const tier = (item: Item) => {
    const label = labelOf(item).toLowerCase()
    if (label === needle) return 0
    if (label.startsWith(needle)) return 1
    return label.includes(needle) ? 2 : 3
  }
  // `textOf` contains the label, so every label hit is also a fuzzy hit: re-tier the fuzzy matches and rank by tier.
  return items
    .flatMap((item, index) => {
      const match = matchOf(needle, textOf(item))
      return match === null ? [] : [{ item, index, tier: tier(item), score: match.score, labelLength: labelOf(item).length }]
    })
    .sort((left, right) => left.tier - right.tier || right.score - left.score || left.labelLength - right.labelLength || left.index - right.index)
    .map(entry => entry.item)
}
