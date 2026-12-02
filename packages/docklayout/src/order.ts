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

/** An orderable that may also stand in for another item of its slot. */
export interface SlotOrderable extends Orderable {
  /** The id of another item in the same slot this item stands in for. */
  readonly replace?: string | undefined
}

/**
 * A claim the slot could not honour, as data: an id that names nothing, two items claiming one target, a replacement
 * of a replacement, or an order cycle. Nothing is logged and nothing is thrown; a later slice surfaces these.
 */
export type SlotDiagnostic =
  | { readonly _tag: 'UnknownTarget'; readonly item: string; readonly field: 'replace' | 'before' | 'after'; readonly target: string }
  | { readonly _tag: 'ContestedReplace'; readonly target: string; readonly items: ReadonlyArray<string> }
  | { readonly _tag: 'ReplaceChain'; readonly item: string; readonly target: string }
  | { readonly _tag: 'Cycle'; readonly items: ReadonlyArray<string> }

export interface ResolvedSlot<A> {
  readonly ordered: ReadonlyArray<A>
  /** The ids of the items that were replaced, so a caller can say what it hid. */
  readonly replaced: ReadonlyArray<string>
  readonly diagnostics: ReadonlyArray<SlotDiagnostic>
}

const diagnosticKey = (diagnostic: SlotDiagnostic) =>
  diagnostic._tag === 'ContestedReplace' ? diagnostic.target : diagnostic._tag === 'Cycle' ? diagnostic.items.join(',') : diagnostic.item

const compareDiagnostics = (left: SlotDiagnostic, right: SlotDiagnostic) => {
  if (left._tag !== right._tag) return left._tag < right._tag ? -1 : 1
  const [l, r] = [diagnosticKey(left), diagnosticKey(right)]
  return l < r ? -1 : l > r ? 1 : 0
}

/**
 * Resolves one slot's items: a `replace` claim puts its item where the target was (inheriting the target's rank, and
 * its `before`/`after` when the replacement declares neither), hides the target, and moves every other item that named
 * the target to the replacement. Broken claims come back as diagnostics rather than being silently dropped: an
 * unknown target or a replacement of a replacement drops the claiming item, a contested target drops every claimant
 * and keeps the target. Ordering is then `orderContributions`, whose unknown ids and cycle are reported the same way.
 * Never depends on registration order.
 */
export const resolveSlot = <A extends SlotOrderable>(items: ReadonlyArray<A>): ResolvedSlot<A> => {
  const byId = new Map(items.map(item => [item.id, item]))
  const diagnostics: Array<SlotDiagnostic> = []
  const dropped = new Set<string>()
  const claimants = new Map<string, Array<A>>()
  for (const item of items) {
    const target = item.replace
    if (target === undefined) continue
    const replaced = byId.get(target)
    if (replaced === undefined || target === item.id) {
      diagnostics.push({ _tag: 'UnknownTarget', item: item.id, field: 'replace', target })
      dropped.add(item.id)
    } else if (replaced.replace !== undefined) {
      diagnostics.push({ _tag: 'ReplaceChain', item: item.id, target })
      dropped.add(item.id)
    } else {
      const group = claimants.get(target)
      if (group === undefined) claimants.set(target, [item])
      else group.push(item)
    }
  }
  /** The one item standing in for each target; a contested target has none. */
  const standingIn = new Map<string, A>()
  for (const [target, group] of claimants) {
    const [first] = group
    if (group.length === 1 && first !== undefined) {
      standingIn.set(target, first)
      continue
    }
    diagnostics.push({ _tag: 'ContestedReplace', target, items: group.map(item => item.id).sort() })
    for (const item of group) dropped.add(item.id)
  }
  const replaced = [...standingIn.keys()].sort()
  const rewritten = (ids: ReadonlyArray<string> | undefined) => ids?.map(id => standingIn.get(id)?.id ?? id)
  const resolved = items
    .filter(item => !dropped.has(item.id) && !replaced.includes(item.id))
    .map(item => {
      const target = item.replace
      const inherited = target !== undefined && standingIn.get(target)?.id === item.id ? byId.get(target) : undefined
      const declaresOrder = item.before !== undefined || item.after !== undefined
      return {
        ...item,
        rank: item.rank ?? inherited?.rank,
        before: rewritten(declaresOrder ? item.before : inherited?.before),
        after: rewritten(declaresOrder ? item.after : inherited?.after),
      }
    })
  const present = new Set(resolved.map(item => item.id))
  for (const item of resolved) {
    for (const earlier of item.after ?? []) {
      if (!present.has(earlier) && earlier !== item.id) diagnostics.push({ _tag: 'UnknownTarget', item: item.id, field: 'after', target: earlier })
    }
    for (const later of item.before ?? []) {
      if (!present.has(later) && later !== item.id) diagnostics.push({ _tag: 'UnknownTarget', item: item.id, field: 'before', target: later })
    }
  }
  const { ordered, cycle } = orderContributions(resolved)
  if (cycle.length > 0) diagnostics.push({ _tag: 'Cycle', items: cycle })
  return { ordered, replaced, diagnostics: diagnostics.sort(compareDiagnostics) }
}
