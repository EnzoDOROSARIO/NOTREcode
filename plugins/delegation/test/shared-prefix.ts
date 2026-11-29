import type { ModelRequest } from '@maocode/models/contracts'

/**
 * The bytes a provider prompt cache keys on, in the order a request sends them: the tool definitions, then the system
 * prompt. A provider caches that prefix (Anthropic marks its end with `cache_control`, OpenAI and DeepSeek key on it), so
 * two requests that agree there get one cache read and only the tail is paid. This module measures that agreement on the
 * real serialized requests, so a test can claim byte equality — or name the first byte that differs — and never a
 * shorter match that looks like one.
 */
export interface RequestPrefix {
  readonly tools: string
  readonly system: string
}

export const prefixOf = (request: ModelRequest): RequestPrefix => ({
  tools: JSON.stringify(request.tools ?? []),
  system: request.system ?? '',
})

export interface PrefixDiff {
  readonly toolsEqual: boolean
  readonly systemEqual: boolean
  /** Bytes of the system prompt the two requests share, from its start. */
  readonly systemShared: number
  /** What follows the shared bytes on the child side: a child's lineage block, when the fix landed. */
  readonly childTail: string
  /** Where the tool serializations first differ, or undefined when they are equal. */
  readonly toolsMismatchAt: number | undefined
  /** Where the system prompts first differ, or undefined when they are equal. */
  readonly systemMismatchAt: number | undefined
}

/** Length of the longest common prefix of two strings. */
const sharedLength = (left: string, right: string) => {
  const limit = Math.min(left.length, right.length)
  for (let index = 0; index < limit; index++) if (left[index] !== right[index]) return index
  return limit
}

const same = (left: string, right: string) => left === right

/** Compare a coordinator's request with the request a child of it sends. */
export const comparePrefixes = (parent: ModelRequest, child: ModelRequest): PrefixDiff => {
  const left = prefixOf(parent)
  const right = prefixOf(child)
  const systemShared = sharedLength(left.system, right.system)
  return {
    toolsEqual: same(left.tools, right.tools),
    systemEqual: same(left.system, right.system),
    systemShared,
    childTail: right.system.slice(systemShared),
    toolsMismatchAt: left.tools === right.tools ? undefined : sharedLength(left.tools, right.tools),
    systemMismatchAt: left.system === right.system ? undefined : systemShared,
  }
}

/** A one-line reason a comparison failed: nothing matched, or which side diverged and where. */
export const describePrefixDiff = (diff: PrefixDiff) => {
  const parts: Array<string> = []
  if (!diff.toolsEqual) parts.push(`tools diverge at byte ${diff.toolsMismatchAt ?? 0}`)
  if (!diff.systemEqual) parts.push(`system prompt shares ${diff.systemShared} bytes then diverges; the child continues ${JSON.stringify(diff.childTail)}`)
  return parts.length === 0 ? 'tools and system prompt are byte-identical' : parts.join('; ')
}
