import { CurrentInvocation, invoke, type Invocation } from '@maocode/kernel'
import { modelsLimits } from '@maocode/models'
import type { ModelMessage } from '@maocode/models/contracts'
import { Effect } from 'effect'
import { assemblePrompt, threadMessages } from './context.ts'
import type { AgentMode, CompactResult } from './contracts.ts'
import { callModel, postOnce } from './engine.ts'
import { type CompactionMarker, Conversation, partKinds } from './history.ts'
import type { FrozenPrefixes } from './prompt-prefix.ts'
import type { ResolvedAgent, ResolvedCompaction, ResolvedMemory } from './settings.ts'

const summarizerSystem = [
  'You summarize the earlier part of a conversation between a user and a coding agent so the agent can continue without it.',
  'Keep: the goal and constraints the user stated, decisions made, files and commands involved, what was done and verified, and open problems.',
  'Drop: chit-chat, repeated tool output, and anything already superseded. Write plain prose and short lists, no preamble.',
].join(' ')

export interface CompactInput {
  readonly threadId: string
  readonly agent: ResolvedAgent
  readonly model: string
  readonly settings: ResolvedCompaction
  readonly memory: ResolvedMemory
  readonly force: boolean
  readonly idempotencyKey: string | undefined
  /** The prompt the turn sends, so the estimate the threshold compares is the same one. */
  readonly mode: AgentMode
  readonly dropTools: ReadonlyArray<string>
  readonly frozen: FrozenPrefixes | undefined
}

const refusalOf = (input: { readonly keptTokens: number; readonly limit: number; readonly model: string }) =>
  `The system prompt, tool specs and recent turns a summary keeps already take about ${input.keptTokens} tokens, over the ${input.limit}-token compaction threshold of ${input.model}, so a summary cannot bring the prompt under it. Next: give the agent fewer tools, shorten its system prompt or AGENTS.md, lower the compaction setting keepRecentTurns, or switch to a model with a larger context window.`

/** The invocation the marker and the summary call run as: the agent, for whoever asked. */
const asAgent = (agent: ResolvedAgent, caller: Invocation, threadId: string, correlationId: string): Invocation => ({
  participant:
    caller.participant.id === agent.participantId
      ? caller.participant
      : { id: agent.participantId, kind: 'agent', onBehalfOf: caller.participant.onBehalfOf ?? caller.participant },
  scope: { ...caller.scope, thread: threadId },
  correlationId,
})

/**
 * The default `context.compact`: prune large tool results older than the kept turns; if the prompt still passes the
 * threshold (or `force`), summarize everything before the kept turns with one model call. The result is a marker
 * message the prompt builder applies; stored messages never change.
 */
export const compactThread = (input: CompactInput) =>
  Effect.gen(function* () {
    const caller = yield* CurrentInvocation
    const messages = yield* threadMessages(input.threadId)
    if (input.idempotencyKey !== undefined) {
      const earlier = messages.find(message => message.correlationId === input.idempotencyKey && Conversation.markerOf(message) !== undefined)
      const marker = earlier === undefined ? undefined : Conversation.markerOf(earlier)
      if (earlier !== undefined && marker !== undefined)
        return {
          compacted: true,
          pruned: marker.pruned,
          summarizedThrough: marker.throughSeq,
          tokensBefore: marker.tokensBefore,
          tokensAfter: marker.tokensAfter,
          markerSeq: earlier.seq,
        } satisfies CompactResult
    }
    const { prompt } = yield* assemblePrompt({
      threadId: input.threadId,
      agent: input.agent,
      model: input.model,
      messages,
      memory: input.memory,
      mode: input.mode,
      dropTools: input.dropTools,
      frozen: input.frozen,
    })
    const limit = Math.floor(
      input.settings.windowOf(input.model, (yield* invoke(modelsLimits, { model: input.model }))?.contextWindow ?? null) * input.settings.threshold,
    )
    const tokensBefore = prompt.estimatedTokens
    const unchanged: CompactResult = { compacted: false, pruned: [], summarizedThrough: null, tokensBefore, tokensAfter: tokensBefore, markerSeq: null }
    if (!input.force && tokensBefore <= limit) return unchanged

    const history = prompt.history
    const keep = { headChars: input.settings.pruneHeadChars, tailChars: input.settings.pruneTailChars }
    const { head, tail } = Conversation.split(history.entries, input.settings.keepRecentTurns)
    // Only results outside the live cached window: pruning one inside it would rewrite the bytes a provider cache holds.
    const window = new Set(Conversation.windowResults(history.entries))
    const newlyPruned = Conversation.largeResults(head, input.settings.pruneMinChars).filter(id => !history.pruned.has(id) && !window.has(id))
    const pruned = new Map([...history.pruned, ...newlyPruned.map(id => [id, keep] as const)])
    const estimate = (messagesAfter: ReadonlyArray<ModelMessage>) =>
      Math.ceil(JSON.stringify({ system: prompt.system, messages: messagesAfter, tools: prompt.tools }).length / 4)
    const afterPruning = estimate(Conversation.toModelMessages({ ...history, pruned }))
    // A summary replaces only the head: what it keeps is the floor no summary can go below.
    const keptTokens = estimate(Conversation.toModelMessages({ entries: tail, summary: undefined, pruned }))
    const refusal = !input.force && afterPruning > limit && keptTokens > limit ? refusalOf({ keptTokens, limit, model: input.model }) : undefined

    const correlationId = input.idempotencyKey ?? caller.correlationId
    const as = asAgent(input.agent, caller, input.threadId, correlationId)
    const write = (marker: CompactionMarker) =>
      Effect.map(
        postOnce({
          threadId: input.threadId,
          parts: [{ _tag: 'Extension', kind: partKinds.compaction, data: { ...marker, pruned: [...marker.pruned] } }],
          key: correlationId,
          as,
        }),
        message =>
          ({
            compacted: true,
            pruned: marker.pruned,
            summarizedThrough: marker.throughSeq,
            tokensBefore,
            tokensAfter: marker.tokensAfter,
            markerSeq: message.seq,
          }) satisfies CompactResult,
      )

    if (head.length === 0 || refusal !== undefined || (!input.force && afterPruning <= limit)) {
      const refused = refusal === undefined ? {} : { refusal }
      if (newlyPruned.length === 0) return { ...unchanged, ...refused }
      const prunedOnly = yield* write({ summary: null, throughSeq: null, pruned: newlyPruned, kept: keep, tokensBefore, tokensAfter: afterPruning })
      return { ...prunedOnly, ...refused }
    }

    const transcript = Conversation.transcript(Conversation.toModelMessages({ entries: head, summary: history.summary, pruned }))
    const skills = input.settings.keepLoadedSkills ? [...new Set([...(history.summary?.skills ?? []), ...Conversation.loadedSkills(head)])] : []
    const answer = yield* callModel({
      request: {
        model: input.settings.model ?? input.model,
        system: summarizerSystem,
        messages: [{ role: 'user', content: `Summarize this conversation:\n\n${transcript}` }],
      },
      as,
    })
    const throughSeq = head.reduce((max, entry) => Math.max(max, entry.seq), 0)
    const summarized = {
      ...history,
      entries: history.entries.filter(entry => entry.seq > throughSeq),
      summary: { text: answer.text, throughSeq, skills },
      pruned,
    }
    const marker: CompactionMarker = {
      summary: answer.text,
      throughSeq,
      pruned: newlyPruned,
      kept: keep,
      tokensBefore,
      tokensAfter: estimate(Conversation.toModelMessages(summarized)),
    }
    return yield* write(skills.length === 0 ? marker : { ...marker, skills })
  }).pipe(Effect.withSpan('context compact', { attributes: { threadId: input.threadId, agent: input.agent.id, force: input.force } }))
