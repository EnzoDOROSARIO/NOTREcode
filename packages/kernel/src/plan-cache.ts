export interface PlanCacheStats {
  readonly size: number
  readonly capacity: number
  /** Plans dropped to stay under `capacity` since the generation was built. */
  readonly evictions: number
}

/**
 * Least-recently-used map for keyed plans (scoped or matched contributions), so a long-lived server that sees many
 * threads × participants × match keys keeps a bounded set. `Map` keeps insertion order: a hit re-inserts its key.
 */
export const makePlanCache = <V>(capacity: number) => {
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

export type PlanCache<V> = ReturnType<typeof makePlanCache<V>>
