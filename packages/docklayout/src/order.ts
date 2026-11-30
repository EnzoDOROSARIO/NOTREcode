/**
 * Orders contributions that say `before` / `after` other ids, like kernel contributions declare their order: a
 * topological sort with ties broken by `rank` then id, so the result never depends on registration order. A cycle
 * keeps the tie-break order for the items in it and is reported, never thrown.
 */
export interface Orderable {
  readonly id: string
  readonly before?: ReadonlyArray<string> | undefined
  readonly after?: ReadonlyArray<string> | undefined
  /** Lower first among items no constraint orders; default 0. */
  readonly rank?: number | undefined
}

const compare = (left: Orderable, right: Orderable) => (left.rank ?? 0) - (right.rank ?? 0) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

export interface OrderedContributions<A> {
  readonly ordered: ReadonlyArray<A>
  readonly cycle: ReadonlyArray<string>
}

export const orderContributions = <A extends Orderable>(items: ReadonlyArray<A>): OrderedContributions<A> => {
  const byId = new Map(items.map(item => [item.id, item]))
  const incoming = new Map(items.map(item => [item.id, new Set<string>()]))
  for (const item of items) {
    for (const later of item.before ?? []) if (byId.has(later) && later !== item.id) incoming.get(later)?.add(item.id)
    for (const earlier of item.after ?? []) if (byId.has(earlier) && earlier !== item.id) incoming.get(item.id)?.add(earlier)
  }
  const ordered: Array<A> = []
  const placed = new Set<string>()
  const remaining = [...items].sort(compare)
  while (remaining.length > 0) {
    const index = remaining.findIndex(item => [...(incoming.get(item.id) ?? [])].every(id => placed.has(id)))
    if (index === -1) break
    const [next] = remaining.splice(index, 1)
    if (next === undefined) break
    ordered.push(next)
    placed.add(next.id)
  }
  return { ordered: [...ordered, ...remaining], cycle: remaining.map(item => item.id) }
}
