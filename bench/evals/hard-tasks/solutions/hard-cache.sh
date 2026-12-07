#!/bin/sh
# Reference solution: expiry on read, a read or a write is a use, least recently used evicted.
cat > src/cache.js <<'JS'
/**
 * An in-memory cache with a time to live and a maximum size.
 * `now` is injectable so a test can move the clock without sleeping.
 */
export const makeCache = ({ ttlMs, max, now = Date.now }) => {
  const entries = new Map()
  const live = key => {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= now()) {
      entries.delete(key)
      return undefined
    }
    // A read is a use: move the entry to the most recently used end (the last one).
    entries.delete(key)
    entries.set(key, entry)
    return entry
  }
  return {
    get: key => live(key)?.value,
    set: (key, value) => {
      entries.delete(key)
      entries.set(key, { value, expiresAt: now() + ttlMs })
      while (entries.size > max) entries.delete(entries.keys().next().value)
    },
    size: () => entries.size,
  }
}
JS
