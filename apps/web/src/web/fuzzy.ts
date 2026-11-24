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
    if (index === 0 || /\W/.test(haystack.charAt(index - 1))) score += 8
    previous = index
    from = index + 1
  }
  return score
}

/** Whether every character of `query` appears in `text`, in order. */
export const fuzzyMatch = (query: string, text: string): boolean => scoreOf(query, text) !== null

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
