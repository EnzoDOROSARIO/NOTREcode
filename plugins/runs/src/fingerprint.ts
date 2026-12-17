import { ContentHash } from '@notrecode/kernel/hash'
import { Schema } from 'effect'

const JsonObject = Schema.Record(Schema.String, Schema.Json)
const isJsonObject = Schema.is(JsonObject)
const isJsonArray = Schema.is(Schema.Array(Schema.Json))

/** JSON with object keys sorted, so two equal values serialize the same whatever order their keys were built in. */
const canonical = (value: Schema.Json): string => {
  if (isJsonArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isJsonObject(value))
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/**
 * A 64-bit content address of a JSON-like value: two 32-bit FNV-1a hashes with different offset bases, in one pass over
 * its canonical JSON. What a run record stores for prompts and tool definitions; not a security hash.
 */
export const fingerprint = (value: Schema.Json): string => ContentHash.long(canonical(value))

/**
 * A tool definition a model call advertises, as far as hashing is concerned: the name a record keys on, and whatever
 * else the definition carries.
 */
export type ToolDefinition = {
  readonly name: string
}

/** What a step record stores about the tool definitions it sent: the whole set's hash, and one per tool name. */
export type ToolFingerprints = {
  readonly fingerprint: string
  readonly byName: Record<string, string>
}

/**
 * A tool definition object the kernel keeps across the steps of a turn: `stepInputs` hashes the same spec objects on
 * every step, so their canonical JSON is built once and reused. A spec whose content changes is a new object (the
 * agent loop rebuilds its toolset), so identity is the right key.
 */
// oxlint-disable-next-line notrecode/no-module-state -- a cache by definition object; a fresh copy rebuilds it
const canonicalDefinitions = new WeakMap<ToolDefinition, string>()

const canonicalDefinition = (tool: ToolDefinition): string => {
  const kept = canonicalDefinitions.get(tool)
  if (kept !== undefined) return kept
  const built = canonical(tool)
  canonicalDefinitions.set(tool, built)
  return built
}

/**
 * A spec object's hash, built once. Kept separately from its canonical JSON so a step's `byName` map costs a lookup per
 * tool instead of a pass over every definition's text.
 */
// oxlint-disable-next-line notrecode/no-module-state -- a cache by definition object; a fresh copy rebuilds it
const hashesByDefinition = new WeakMap<ToolDefinition, string>()

const hashDefinition = (tool: ToolDefinition): string => {
  const kept = hashesByDefinition.get(tool)
  if (kept !== undefined) return kept
  const built = ContentHash.long(canonicalDefinition(tool))
  hashesByDefinition.set(tool, built)
  return built
}

/** Whole sets already hashed, keyed by their tools' names and hashes: a turn sends the same set on every step. Bounded. */
// oxlint-disable-next-line notrecode/no-module-state -- a bounded hash cache; a fresh copy rebuilds it
const hashedSets = new Map<string, string>()
const hashedSetsLimit = 8

/** What a step record stores about the tool definitions it sent: the whole set's hash, and one per tool name. */
export const toolFingerprints = (tools: ReadonlyArray<ToolDefinition>): ToolFingerprints => {
  const hashes = tools.map(tool => hashDefinition(tool))
  const key = tools.map((tool, index) => `${tool.name}:${hashes[index] ?? ''}`).join('\u0000')
  let fingerprint = hashedSets.get(key)
  if (fingerprint === undefined) {
    // The canonical JSON of an array is `[...]` over its items' canonical JSON, so this equals `fingerprint(tools)`.
    fingerprint = ContentHash.long(`[${tools.map(tool => canonicalDefinition(tool)).join(',')}]`)
    if (hashedSets.size >= hashedSetsLimit) {
      const oldest = hashedSets.keys().next()
      if (!oldest.done) hashedSets.delete(oldest.value)
    }
    hashedSets.set(key, fingerprint)
  }
  return { fingerprint, byName: Object.fromEntries(tools.map((tool, index) => [tool.name, hashes[index] ?? 'null'])) }
}
