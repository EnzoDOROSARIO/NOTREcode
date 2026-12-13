import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, type Schema } from 'effect'
import { type Message, type MessagePart, type MessagesEvent, messagesList, messagesWatch } from './contracts.ts'

type Json = typeof Schema.Json.Type

const defaultPatterns: ReadonlyArray<RegExp> = [/\bsk-[A-Za-z0-9_-]{8,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g]

/**
 * Agents get a redacted view of every thread; humans keep the original. Matched on participant kind, so `explain`
 * shows it applied for an agent and skipped for a human. One projection covers `messages.list` pages, the watch
 * snapshot and every delta, so a catch-up view and a live view never disagree. The stored message is unchanged.
 */
export const agentRedactionPlugin = (options: { readonly patterns?: ReadonlyArray<RegExp>; readonly replacement?: string } = {}) => {
  const patterns = options.patterns ?? defaultPatterns
  const replacement = options.replacement ?? '[redacted]'
  const redactText = (text: string) => patterns.reduce((redacted, pattern) => redacted.replace(pattern, replacement), text)
  const redactJson = (value: Json): Json => {
    if (typeof value === 'string') return redactText(value)
    if (Array.isArray(value)) return value.map(redactJson)
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactJson(entry)]))
    return value
  }
  const redactPart = (part: MessagePart): MessagePart => {
    switch (part._tag) {
      case 'Text':
        return { _tag: 'Text', text: redactText(part.text) }
      case 'ToolCall':
        return { _tag: 'ToolCall', callId: part.callId, tool: part.tool, input: redactJson(part.input) }
      case 'ToolResult':
        return { _tag: 'ToolResult', callId: part.callId, output: redactJson(part.output), isError: part.isError }
      case 'Extension':
        return { _tag: 'Extension', kind: part.kind, data: redactJson(part.data) }
      case 'AttachmentRef':
        return part
    }
  }
  const redactMessage = (message: Message): Message => ({ ...message, parts: message.parts.map(redactPart) })
  const redactEvent = (event: MessagesEvent): MessagesEvent =>
    event._tag === 'Snapshot'
      ? { _tag: 'Snapshot', thread: event.thread, messages: event.messages.map(redactMessage), cursor: event.cursor }
      : { _tag: 'Delta', message: redactMessage(event.message), cursor: event.cursor }

  return definePlugin({
    id: 'threads-agent-redaction',
    version: '0.1.0',
    setup: Effect.succeed([
      contribute(messagesWatch).finalize({
        name: 'agents-see-redacted',
        band: 'policy',
        match: { participant: 'agent' },
        map: event => Effect.succeed(redactEvent(event)),
      }),
      contribute(messagesList).finalize({
        name: 'agents-see-redacted',
        band: 'policy',
        match: { participant: 'agent' },
        map: page => Effect.succeed({ ...page, messages: page.messages.map(redactMessage) }),
      }),
    ]),
  })
}
