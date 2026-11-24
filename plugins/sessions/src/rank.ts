import type { Match } from './store.ts'

export interface Ranked {
  readonly key: string
  /** Distinct query words found in the session's matched messages. */
  readonly words: number
  readonly matches: number
  /** Sum of the matched messages' BM25 relevance (higher is better). */
  readonly relevance: number
  readonly best: Match
}

const wordsIn = (text: string, words: ReadonlyArray<string>) => {
  const haystack = text.toLowerCase()
  return words.filter(word => haystack.includes(word))
}

/**
 * Sessions from matched messages: more distinct query words first (a session that has every word beats one that
 * repeats a single word), then summed BM25 relevance, then the newest. The best message (most words, best BM25)
 * gives the snippet.
 */
export const rankSessions = (input: {
  readonly matches: ReadonlyArray<Match>
  readonly words: ReadonlyArray<string>
  readonly updatedAt: (key: string) => number
}): ReadonlyArray<Ranked> => {
  const sessions = new Map<string, { words: Set<string>; matches: number; relevance: number; best: Match; bestWords: number }>()
  for (const match of input.matches) {
    const found = wordsIn(match.text, input.words)
    if (found.length === 0) continue
    const current = sessions.get(match.key)
    if (current === undefined) {
      sessions.set(match.key, { words: new Set(found), matches: 1, relevance: -match.rank, best: match, bestWords: found.length })
      continue
    }
    for (const word of found) current.words.add(word)
    current.matches += 1
    current.relevance += -match.rank
    if (found.length > current.bestWords || (found.length === current.bestWords && match.rank < current.best.rank)) {
      current.best = match
      current.bestWords = found.length
    }
  }
  return [...sessions.entries()]
    .map(([key, entry]) => ({ key, words: entry.words.size, matches: entry.matches, relevance: entry.relevance, best: entry.best }))
    .sort(
      (left, right) =>
        right.words - left.words ||
        right.relevance - left.relevance ||
        input.updatedAt(right.key) - input.updatedAt(left.key) ||
        left.key.localeCompare(right.key),
    )
}

/** One line around the first query word in `text`, clipped to about 200 characters. */
export const snippetOf = (text: string, words: ReadonlyArray<string>): string => {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const lower = flat.toLowerCase()
  const at = Math.min(...words.map(word => lower.indexOf(word)).filter(index => index >= 0), flat.length)
  const start = Math.max(0, at - 60)
  const end = Math.min(flat.length, start + 200)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}
