// Ported from apps/web/src/web/fuzzy.ts (this repository, MIT): the palette and pickers rank as the web palette does.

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
 * it, then the other fuzzy matches of `textOf` (which must contain the label). `runs.kinds` finds `runs.kinds`, not a longer fuzzy hit.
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
  // `textOf` contains the label, so every label hit is also a fuzzy hit: re-tier the fuzzy order, stable within a tier.
  return fuzzyRank(items, query, textOf)
    .map((item, index) => ({ item, index, tier: tier(item) }))
    .sort((left, right) => left.tier - right.tier || left.index - right.index)
    .map(entry => entry.item)
}
