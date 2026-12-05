import type { MarketEntry } from './contracts.ts'

/** Every word a marketplace search looks in: the name, the pitch, the area and tags, and each feature line. */
const haystackOf = (entry: MarketEntry): string =>
  [
    entry.id,
    entry.name,
    entry.description,
    entry.pitch ?? '',
    entry.area ?? '',
    ...entry.tags,
    ...entry.useCases,
    ...entry.features.flatMap(feature => [feature.title, feature.summary]),
  ]
    .join(' ')
    .toLowerCase()

/**
 * The one marketplace search, shared by `plugins.catalog` and the Discover page's instant filter: an entry matches when
 * it mentions every word of the query, in any order (Raycast's store search).
 */
export const matchesMarketQuery = (entry: MarketEntry, query: string): boolean => {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  if (words.length === 0) return true
  const haystack = haystackOf(entry)
  return words.every(word => haystack.includes(word))
}
