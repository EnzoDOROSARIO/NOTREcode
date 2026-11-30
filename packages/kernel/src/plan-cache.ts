export interface PlanCacheStats {
  readonly size: number
  readonly capacity: number
  /** Plans dropped to stay under `capacity` since the generation was built. */
  readonly evictions: number
}

/**
 * Least-recently-used map for keyed plans (scoped or matched contributions), so a long-lived server that sees many
 * threads × participants × match keys keeps a bounded set. `Map` keeps insertion order, so a hit and a replacement
 * both re-insert their key: only the oldest entry is ever evicted.
 */
export interface PlanCache<V> {
  readonly get: (key: string) => V | undefined
  readonly set: (key: string, value: V) => void
  readonly stats: () => PlanCacheStats
}

/** Builds one generation's keyed plan cache. It must keep at most `capacity` entries. */
export type PlanCachePolicy = <V>(capacity: number) => PlanCache<V>

export const makePlanCache: PlanCachePolicy = <V>(capacity: number): PlanCache<V> => {
  const entries = new Map<string, V>()
  let evictions = 0
  return {
    get: (key: string): V | undefined => {
      const value = entries.get(key)
      if (value === undefined) return undefined
      entries.delete(key)
      entries.set(key, value)
      return value
    },
    set: (key: string, value: V): void => {
      // Delete first so a replacement takes the newest position, like a hit does: `Map.set` alone would keep the
      // original insertion order and leave the refreshed plan as the next eviction victim.
      entries.delete(key)
      entries.set(key, value)
      if (entries.size <= capacity) return
      const oldest = entries.keys().next()
      if (oldest.done === true) return
      entries.delete(oldest.value)
      evictions++
    },
    stats: (): PlanCacheStats => ({ size: entries.size, capacity, evictions }),
  }
}
