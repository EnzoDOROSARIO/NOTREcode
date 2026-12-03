/**
 * What a chip says about the reference it draws, read through the operations every other view reads (`threads.get`,
 * `agents.list`, `skills.list`, `backlog.get`) and kept for the page's life: a message that mentions a thread twice, or
 * the composer redrawing on every keystroke, asks once. A file needs no read: its token is its path.
 *
 * A thread with no title yet is not kept: the auto-title lands after its first answer, and the next draw asks again.
 */
import { agentsList } from '@maocode/agent-loop/contracts'
import { backlogGet } from '@maocode/backlog/contracts'
import type { Mention } from '@maocode/runtime-contracts/mention-tokens'
import { skillsList } from '@maocode/skills/contracts'
import { threadsGet } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { KernelClient } from '../kernel-client.ts'
import { type MentionLabel, type MentionLabels, MentionChips } from './mention-chips.ts'

const learned = new Map<string, MentionLabel>()

const missing: MentionLabel = { found: false, label: '', glyph: '', tone: null }

const found = (label: string): MentionLabel => ({ found: true, label, glyph: '', tone: null })

/** One read's answer, or `missing` when it failed: a chip says "nothing answers for this", never an error banner. */
const orMissing = <A, E>(effect: Effect.Effect<A, E, KernelClient>, label: (answer: A) => MentionLabel) =>
  effect.pipe(
    Effect.map(label),
    Effect.orElseSucceed(() => missing),
  )

/** The labels for `mentions`: the ones learned before, and one read per kind for the rest. */
const resolve = Effect.fn('mention labels resolve')(function* (mentions: ReadonlyArray<Mention>) {
  const asked = mentions.filter(mention => mention.kind !== 'file' && !learned.has(MentionChips.key(mention)))
  if (asked.length > 0) {
    const client = yield* KernelClient
    const wants = (kind: Mention['kind']) => asked.filter(mention => mention.kind === kind)
    const agents = wants('agent')
    const skills = wants('skill')
    const [agentList, skillList, threads, items] = yield* Effect.all(
      [
        agents.length === 0 ? Effect.succeed([]) : client.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => [])),
        skills.length === 0 ? Effect.succeed([]) : client.invoke(skillsList, {}).pipe(Effect.orElseSucceed(() => [])),
        Effect.forEach(wants('thread'), mention => orMissing(client.invoke(threadsGet, { thread: mention.target }), thread => found(thread.title)), {
          concurrency: 4,
        }),
        Effect.forEach(wants('backlog'), mention => orMissing(client.invoke(backlogGet, { id: mention.target }), detail => found(detail.item.title)), {
          concurrency: 4,
        }),
      ],
      { concurrency: 4 },
    )
    for (const mention of agents) {
      const agent = agentList.find(candidate => candidate.id === mention.target)
      learned.set(
        MentionChips.key(mention),
        agent === undefined ? missing : { found: true, label: agent.name ?? agent.id, glyph: agent.glyph ?? '', tone: agent.tone ?? null },
      )
    }
    for (const mention of skills) learned.set(MentionChips.key(mention), skillList.some(skill => skill.name === mention.target) ? found('') : missing)
    for (const [index, mention] of wants('thread').entries()) learned.set(MentionChips.key(mention), threads[index] ?? missing)
    for (const [index, mention] of wants('backlog').entries()) learned.set(MentionChips.key(mention), items[index] ?? missing)
  }
  const labels: Record<string, MentionLabel> = {}
  for (const mention of mentions) {
    const label = learned.get(MentionChips.key(mention))
    if (label !== undefined) labels[MentionChips.key(mention)] = label
  }
  // An untitled thread answers this draw and is asked again on the next one.
  for (const [key, label] of Object.entries(labels)) if (key.startsWith('thread:') && label.found && label.label === '') learned.delete(key)
  return labels satisfies MentionLabels
})

/** The labels a page has learned for its chips. */
export class MentionLabelReads {
  static readonly resolve = resolve
  /** What is already known, with no read: the first draw of a chip a page has seen before. */
  static readonly known = (mentions: ReadonlyArray<Mention>): MentionLabels =>
    Object.fromEntries(
      mentions.flatMap(mention => {
        const label = learned.get(MentionChips.key(mention))
        return label === undefined ? [] : [[MentionChips.key(mention), label] as const]
      }),
    )
}
