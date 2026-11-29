/**
 * Ranking and snippets for `spaces.search`, kept pure so the rule is testable without a database.
 *
 * The prefilter (which pages mention every term at all) is SQL; this module decides the order and the text a hit
 * carries, from what the prefilter returned. A title hit weighs three body hits, because a page titled "Risks" is what
 * someone searching "risks" wants first.
 */

/** A term hit in a title counts this many times a hit in the body. */
const titleWeight = 3

/** The words a query searches for, lower-cased and de-duplicated: `"Risks, risk"` is one term. */
const termsOf = (query: string): ReadonlyArray<string> => [
  ...new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}_-]+/u)
      .filter(term => term.length > 0),
  ),
]

const occurrences = (haystack: string, term: string): number => {
  let count = 0
  let index = haystack.indexOf(term)
  while (index >= 0) {
    count += 1
    index = haystack.indexOf(term, index + term.length)
  }
  return count
}

/** How much a page matches: every title occurrence weighs three, every body occurrence one. Zero when a term is missing. */
const scoreOf = (input: { readonly title: string; readonly text: string; readonly terms: ReadonlyArray<string> }): number => {
  const title = input.title.toLowerCase()
  const text = input.text.toLowerCase()
  let score = 0
  for (const term of input.terms) {
    const inTitle = occurrences(title, term)
    const inBody = occurrences(text, term)
    if (inTitle + inBody === 0) return 0
    score += inTitle * titleWeight + inBody
  }
  return score
}

/**
 * A window of the body around the first occurrence of any term, at most `limit` characters: what a hit shows without
 * sending the whole page, marked with an ellipsis when it is not the start of the page.
 */
const snippetOf = (input: { readonly text: string; readonly terms: ReadonlyArray<string>; readonly limit: number }): string => {
  const flat = input.text.replace(/\s+/gu, ' ').trim()
  if (flat.length <= input.limit) return flat
  const lowered = flat.toLowerCase()
  const found = input.terms.map(term => lowered.indexOf(term)).filter(index => index >= 0)
  const first = found.length === 0 ? 0 : Math.min(...found)
  // Half the window before the match, so the term is visible in context, never starting before the text does.
  const start = Math.max(0, first - Math.floor(input.limit / 3))
  const end = Math.min(flat.length, start + input.limit)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`
}

/**
 * A term as a `LIKE` pattern. `_` and `%` are literal characters of a query, and a term keeps `_`: read as wildcards
 * they match pages the query never asked for, which then crowd the real matches out of the candidates.
 */
const likeOf = (term: string): string => `%${term.replace(/[\\%_]/gu, character => `\\${character}`)}%`

/** The `ESCAPE` clause every `likeOf` pattern needs; spelled once so a pattern and its clause cannot drift. */
const likeEscape = "ESCAPE '\\'"

/** An `ORDER BY` clause and the values its placeholders bind, in the order they appear in the SQL. */
interface CandidateOrder {
  readonly order: string
  readonly params: ReadonlyArray<string>
}

/**
 * The `ORDER BY` that keeps the *best* candidates under a `LIMIT`, not the newest: the same score `scoreOf` computes,
 * read off the columns in SQL, so a page titled after the word survives a hundred newer pages that merely mention it.
 * One `?` per term and per column it is counted in, lower-cased, bound in the order they appear.
 */
const bestFirst = (terms: ReadonlyArray<string>): CandidateOrder => {
  if (terms.length === 0) return { order: 'updated_at DESC', params: [] }
  // Occurrences by length: a term that appears N times makes the column N terms longer than itself without the term.
  const counted = (column: string, weight: number) => `${weight} * (LENGTH(${column}) - LENGTH(REPLACE(${column}, ?, ''))) / LENGTH(?)`
  const perTerm = terms.map(() => `(${counted('LOWER(title)', titleWeight)} + ${counted('LOWER(text_cache)', 1)})`)
  return {
    order: `(${perTerm.join(' + ')}) DESC, updated_at DESC`,
    params: terms.flatMap(term => [term, term, term, term]),
  }
}

/** Ranking and snippets for a page search, as one helper (the shape `PageText` and `PageAddresses` use). */
export const PageSearch = { termsOf, scoreOf, snippetOf, likeOf, likeEscape, bestFirst } as const
