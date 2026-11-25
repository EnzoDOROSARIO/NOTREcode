import { Effect } from 'effect'
import type { AgentMode } from './contracts.ts'
import type { MemoryPrompt } from './memory.ts'

/**
 * The frozen part of a thread's prompt: what the system prompt carries that is not the agent's own text or the
 * instruction files. The memory digest is read once per thread and compaction epoch and reused on every later step,
 * so a note saved mid-thread no longer moves the bytes a provider cache keys on. A compaction rewrites the history
 * anyway (the cache misses once), so that is when the digest is read again. In process, per plugin generation: a
 * restart reads it once more.
 */
export interface FrozenPrefixes {
  readonly memory: <E, R>(input: {
    readonly threadId: string
    readonly agentId: string
    /** The seq of the thread's latest compaction marker, 0 without one. */
    readonly epoch: number
    readonly read: Effect.Effect<MemoryPrompt | undefined, E, R>
  }) => Effect.Effect<MemoryPrompt | undefined, E, R>
}

const makeFrozenPrefixes = (): FrozenPrefixes => {
  const frozen = new Map<string, { readonly epoch: number; readonly memory: MemoryPrompt | undefined }>()
  return {
    memory: input =>
      Effect.suspend(() => {
        const key = `${input.threadId}/${input.agentId}`
        const kept = frozen.get(key)
        if (kept !== undefined && kept.epoch === input.epoch) return Effect.succeed(kept.memory)
        return Effect.tap(input.read, memory => Effect.sync(() => frozen.set(key, { epoch: input.epoch, memory })))
      }),
  }
}

/**
 * The plan-mode block at the end of the system prompt. Switching modes changes the offered tools, which come before the
 * system prompt in a provider's cache order, so the cache misses once either way; inside a mode the block is constant.
 */
const modeBlock = (mode: AgentMode): string | undefined =>
  mode === 'plan'
    ? [
        'You are in plan mode: read-only.',
        'Only read-only tools are offered, and any change you attempt (editing files, running commands, starting agents) is refused.',
        'Explore what you need, then answer with a plan: the goal, the changes file by file in order, how to verify them, and open questions.',
        'Do not implement it. The user approves the plan to switch back to build mode, and the plan becomes your instruction.',
      ].join(' ')
    : undefined

/** FNV-1a over the prefix text: equal hashes mean byte-identical prefixes, which is what a provider cache needs. */
const prefixHash = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** The frozen prompt prefix: the per-thread memory cache, the mode block and the hash `agent.context` reports. */
export class PromptPrefix {
  static readonly frozen = makeFrozenPrefixes
  static readonly modeBlock = modeBlock
  static readonly hash = prefixHash
}
