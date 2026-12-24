import type { PromptCall } from '@notrecode/agent-runtime-contracts/turn'
import type { CacheMisses } from '@notrecode/runtime-contracts/usage'
import { sameModel } from './model-names.ts'

const none: CacheMisses = { newText: 0, compaction: 0, expired: 0, rewritten: 0, firstCall: 0, switched: 0, unclassified: 0 }

/** A prompt this much shorter than the one before it was compacted. */
const compactedBelow = 0.7

/**
 * What caused the misses of `call`, whose prompt the cache served `cached` tokens of. `previous` is the session's request
 * before it: null when the session starts here, undefined when nobody saw it.
 */
export const missesOf = (previous: PromptCall | null | undefined, call: PromptCall, cached: number): CacheMisses => {
  const missed = Math.max(0, call.tokens - cached)
  if (previous === undefined) return { ...none, unclassified: missed }
  if (previous === null) return { ...none, firstCall: missed }
  if (call.tokens < previous.tokens * compactedBelow) return { ...none, compaction: missed }
  const newText = Math.min(missed, Math.max(0, call.tokens - previous.tokens))
  const again = missed - newText
  // The last block of a prompt is not always cached to its end: a small rest is that, and not a lost prefix.
  if (again <= Math.max(500, previous.tokens / 100)) return { ...none, newText: missed }
  if (previous.account !== call.account || (previous.model !== null && call.model !== null && !sameModel(previous.model, call.model)))
    return { ...none, newText, switched: again }
  if (previous.at === null || call.at === null) return { ...none, newText, unclassified: again }
  return call.at - previous.at > previous.lifetimeMs ? { ...none, newText, expired: again } : { ...none, newText, rewritten: again }
}

/**
 * The account whose cache still holds the prompt of `last`, a session's latest request, for a turn on `model` (null when
 * nobody named one): null once it expired, or when another model would read nothing of it.
 */
export const cacheHolder = (
  last: PromptCall | undefined,
  turn: { readonly model: string | null; readonly now: number; readonly refreshedAt: number | null },
): string | null => {
  if (last === undefined || last.at === null) return null
  if (turn.model !== null && last.model !== null && !sameModel(turn.model, last.model)) return null
  return turn.now - Math.max(last.at, turn.refreshedAt ?? last.at) < last.lifetimeMs ? last.account : null
}

const causes = ['newText', 'compaction', 'expired', 'rewritten', 'firstCall', 'switched', 'unclassified'] as const

/** The cache misses of one session's requests, summed between two usage rows. */
export class CacheMissTally {
  #previous: PromptCall | null | undefined = undefined
  #sum: CacheMisses = none
  #id: string | null = null
  #calls = 0

  /** The request before the next one: null for a session that starts, undefined when it is not known. */
  start(previous: PromptCall | null | undefined) {
    this.#previous = previous
    this.#id = null
  }

  /** Whether a request was counted, in this row or an earlier one. */
  get seen() {
    return this.#id !== null
  }

  get lastCall(): PromptCall | null {
    return this.#previous ?? null
  }

  /** Counts a request once, however many lines name it. */
  add(id: string, cached: number, call: PromptCall) {
    if (id === this.#id) return
    const found = missesOf(this.#previous, call, cached)
    const sum = { ...this.#sum }
    for (const cause of causes) sum[cause] += found[cause]
    this.#sum = sum
    this.#previous = call
    this.#id = id
    this.#calls += 1
  }

  /**
   * The causes of a usage row's `missed` tokens, and an empty sum for the next row; undefined when no request was seen. A
   * row counts requests the CLI never printed (a subagent's, a title's): what they add is unclassified.
   */
  take(missed: number): CacheMisses | undefined {
    const sum = this.#sum
    const calls = this.#calls
    this.#sum = none
    this.#calls = 0
    if (calls === 0) return undefined
    const named = causes.reduce((total, cause) => total + sum[cause], 0)
    const share = named > missed ? missed / named : 1
    const scaled = { ...none }
    let left = missed
    for (const cause of causes) {
      scaled[cause] = Math.floor(sum[cause] * share)
      left -= scaled[cause]
    }
    return { ...scaled, unclassified: scaled.unclassified + left }
  }
}
