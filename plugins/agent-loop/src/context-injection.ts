import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { Message } from '@notrecode/threads/contracts'
import { Context, Effect, Option, Schema } from 'effect'
import { agentContextInject, ContextInjection } from './context-injection-contracts.ts'
import { ContextReminder } from './context-reminder.ts'
import { postOnce } from './engine.ts'

const authorId = 'agent-loop/context-injection'
const partKind = ContextReminder.partKind
const Identity = Schema.Struct({ kind: ContextInjection.fields.kind, key: Schema.String })
const Delta = Schema.Struct({ agent: Schema.String, changed: Schema.Array(ContextInjection), removed: Schema.Array(Identity) })
const decodeDelta = Schema.decodeUnknownOption(Delta)

const SnapshotRequest = Context.Reference<
  | {
      readonly threadId: string
      readonly agent: string
      readonly seed: ReadonlyArray<ContextInjection>
    }
  | undefined
>('notrecode/agent-loop/ContextInjection/SnapshotRequest', { defaultValue: () => undefined })

export const contextInjectionContributions = [
  contribute(agentContextInject).admit({
    name: 'running-step-only',
    guard: input =>
      Effect.map(SnapshotRequest, request =>
        request?.threadId === input.threadId && request.agent === input.agent
          ? Verdict.allow
          : Verdict.deny('Runtime context can only be collected by the agent loop for its active thread. Use agent.context to inspect the prompt.'),
      ),
  }),
  contribute(agentContextInject).impl({ name: 'snapshot', strength: 'default', run: () => Effect.map(SnapshotRequest, request => request?.seed ?? []) }),
]

const deltaOf = (message: Message) => {
  if (message.author.kind !== 'service' || message.author.id !== authorId) return undefined
  const part = message.parts.find(part => part._tag === 'Extension' && part.kind === partKind)
  return part?._tag === 'Extension' ? Option.getOrUndefined(decodeDelta(part.data)) : undefined
}

const identityOf = (entry: typeof Identity.Type) => JSON.stringify([entry.kind, entry.key])
const label = (entry: typeof Identity.Type) => `${entry.kind} (${entry.key})`
const escapeReminderTags = (text: string) => text.replaceAll(/<(?=\/?system-reminder\b)/gi, '&lt;')

const postContextInjection = (input: {
  readonly threadId: string
  readonly agent: string
  readonly step: number
  readonly key: string
  readonly as: Invocation
  readonly after: number
  readonly messages: ReadonlyArray<Message>
  readonly memory: ContextInjection | undefined
}) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const current = yield* kernel
      .invoke(agentContextInject, { threadId: input.threadId, agent: input.agent, step: input.step })
      .pipe(
        withInvocation(input.as),
        Effect.provideService(SnapshotRequest, { threadId: input.threadId, agent: input.agent, seed: input.memory === undefined ? [] : [input.memory] }),
      )
    const recipient = input.as.participant.id
    const previous = new Map<string, ContextInjection>()
    for (const message of input.messages) {
      if (message.seq <= input.after) continue
      const delta = deltaOf(message)
      if (delta?.agent !== recipient) continue
      for (const item of delta.changed) previous.set(identityOf(item), item)
      for (const item of delta.removed) previous.delete(identityOf(item))
    }
    const next = new Map(current.map(item => [identityOf(item), item]))
    const changed = [...next].flatMap(([id, item]) => {
      const prior = previous.get(id)
      return prior?.text === item.text && prior.source === item.source ? [] : [item]
    })
    const removed = [...previous].flatMap(([id, item]) => (next.has(id) ? [] : [{ kind: item.kind, key: item.key }]))
    if (changed.length === 0 && removed.length === 0) return false
    const body = [...changed.map(item => `${label(item)}:\n${item.text}`), ...removed.map(item => `No longer supplied: ${label(item)}.`)].join('\n\n')
    yield* postOnce({
      threadId: input.threadId,
      key: input.key,
      as: { ...input.as, participant: { kind: 'service', id: authorId } },
      parts: [
        { _tag: 'Text', text: `<system-reminder>\n${escapeReminderTags(body)}\n</system-reminder>` },
        { _tag: 'Extension', kind: partKind, data: { agent: recipient, changed, removed } },
      ],
    })

    return true
  })

export class StoredContextInjection {
  /** A reminder is for the receiving agent, not other agents that may subsequently take turns on this thread. */
  static readonly recipient = (message: Message) => deltaOf(message)?.agent
  static readonly post = postContextInjection
}
