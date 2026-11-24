/** JSON with object keys sorted, so two equal values serialize the same whatever order their keys were built in. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

const hex = (hash: number) => (hash >>> 0).toString(16).padStart(8, '0')

/**
 * A 64-bit content address of a JSON-like value: two 32-bit FNV-1a hashes with different offset bases, in one pass over
 * its canonical JSON. What a run record stores for prompts and tool definitions; not a security hash.
 */
export const fingerprint = (value: unknown): string => {
  const text = canonical(value)
  let first = 0x811c9dc5
  let second = 0x050c5d1f
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x01000193)
  }
  return `${hex(first)}${hex(second)}`
}
