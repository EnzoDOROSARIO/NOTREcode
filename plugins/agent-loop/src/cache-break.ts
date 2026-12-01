import type { CacheBreakSection, StepPrefix } from './history.ts'
import { PromptPrefix } from './prompt-prefix.ts'

/** The part of a model request a provider cache keys on, in the order the provider reads it. */
export interface CacheRequest {
  readonly system: string
  readonly tools: ReadonlyArray<unknown>
  readonly messages: ReadonlyArray<unknown>
}

/**
 * What a step sent, hashed per section, and which section moved first since the step before it. A provider serves its
 * cache from the longest prefix two requests share, so the first section that differs is the one that cost the miss.
 */
export class CacheBreak {
  /** The fingerprint of a request: one hash per section, plus the message count the next step compares up to. */
  static readonly fingerprint = (request: CacheRequest): StepPrefix => ({
    tools: PromptPrefix.hash(JSON.stringify(request.tools)),
    system: PromptPrefix.hash(request.system),
    history: PromptPrefix.hash(JSON.stringify(request.messages)),
    messages: request.messages.length,
  })

  /**
   * The section that broke the cache between two steps, or `undefined` when this request extends the previous one's
   * bytes. `tools` and `system` come before any message in a provider's cache order, so they win over a rewritten
   * history; a history whose kept part moved was rewritten by a compaction when one landed since, else by the loop.
   */
  static readonly sectionOf = (input: {
    readonly previous: StepPrefix | undefined
    readonly request: CacheRequest
    /** Whether a compaction marker was posted above the previous step. */
    readonly compactedSince: boolean
  }): CacheBreakSection | undefined => {
    const { previous, request } = input
    if (previous === undefined) return undefined
    const next = CacheBreak.fingerprint(request)
    if (next.tools !== previous.tools) return 'tools'
    if (next.system !== previous.system) return 'system'
    if (PromptPrefix.hash(JSON.stringify(request.messages.slice(0, previous.messages))) !== previous.history)
      return input.compactedSince ? 'compaction' : 'history'
    return undefined
  }
}
