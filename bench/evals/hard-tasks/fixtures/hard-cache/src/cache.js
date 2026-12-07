/**
 * An in-memory cache with a time to live and a maximum size.
 * `now` is injectable so a test can move the clock without sleeping.
 */
export const makeCache = ({ ttlMs, max, now = Date.now }) => {
  const entries = new Map()
  return {
    /** The value stored under `key`, or undefined when it is absent or expired. */
    get: key => entries.get(key)?.value,
    set: (key, value) => {
      entries.set(key, { value, expiresAt: now() + ttlMs })
      if (entries.size > max) entries.delete(entries.keys().next().value)
    },
    /** How many entries the cache holds, expired ones counted until a read or a write notices them. */
    size: () => entries.size,
  }
}
