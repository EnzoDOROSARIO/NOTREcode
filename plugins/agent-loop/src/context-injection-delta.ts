import type { Message } from '@notrecode/threads/contracts'
import { Option, Schema } from 'effect'
import { ContextInjection } from './context-injection-contracts.ts'
import { ContextReminder } from './context-reminder.ts'

export const authorId = 'agent-loop/context-injection'
export const partKind = ContextReminder.partKind
export const Identity = Schema.Struct({ kind: ContextInjection.fields.kind, key: Schema.String })
const Delta = Schema.Struct({ agent: Schema.String, changed: Schema.Array(ContextInjection), removed: Schema.Array(Identity) })
const decodeDelta = Schema.decodeUnknownOption(Delta)

/** The changes a stored context-injection message carries; `undefined` for any other message. */
export const deltaOf = (message: Message) => {
  if (message.author.kind !== 'service' || message.author.id !== authorId) return undefined
  const part = message.parts.find(part => part._tag === 'Extension' && part.kind === partKind)
  return part?._tag === 'Extension' ? Option.getOrUndefined(decodeDelta(part.data)) : undefined
}

/** A reminder is for the receiving agent, not other agents that may subsequently take turns on this thread. */
export const contextInjectionRecipient = (message: Message) => deltaOf(message)?.agent
