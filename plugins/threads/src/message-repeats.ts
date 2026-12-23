import { Match } from 'effect'
import type { Message, MessagePart } from './contracts.ts'

/** A keeper line's place in its session, as the correlation id of a message made from it ends: `<run>:<line>.<part>/<n>`. */
const position = /^(.+?):(?:retry:)?(\d+\.\d+)\/\d+$/

interface Words {
  readonly said: string
  readonly telling: boolean
}

/** What a part says that another line at the same place would not: too short a text or call id tells nothing apart. */
const wordsOf = (part: MessagePart): Words =>
  Match.valueTags(part, {
    Text: ({ text }) => ({ said: text, telling: text.length >= 40 }),
    ToolCall: ({ callId }) => ({ said: callId, telling: callId.length >= 16 }),
    ToolResult: ({ callId }) => ({ said: callId, telling: callId.length >= 16 }),
    AttachmentRef: ({ uri }) => ({ said: uri, telling: false }),
    Extension: () => ({ said: '', telling: false }),
  })

/** Names the line a message was made from, by its place and what it says; undefined when that does not single it out. */
const lineOf = (message: Message) => {
  const at = position.exec(message.correlationId)
  if (at === null) return undefined
  const parts = message.parts.filter(part => part._tag !== 'Extension')
  const words = parts.map(wordsOf)
  if (!words.some(each => each.telling)) return undefined
  return { run: at[1], line: JSON.stringify([at[2], ...parts.map((part, index) => [part._tag, words[index]?.said])]) }
}

/**
 * The messages without those a second run stored of a line another run had already stored. Until `messages.send` took
 * `once`, two readers of one CLI session (a wake and a live turn, two servers) each posted what they both read; those
 * messages stay in the store, and are left out where a thread is drawn or read back to a model. The first one is kept.
 */
export const withoutRepeats = (messages: ReadonlyArray<Message>): ReadonlyArray<Message> => {
  const firstRun = new Map<string, string | undefined>()
  const kept = messages.filter(message => {
    const made = lineOf(message)
    if (made === undefined) return true
    if (!firstRun.has(made.line)) firstRun.set(made.line, made.run)
    return firstRun.get(made.line) === made.run
  })
  return kept.length === messages.length ? messages : kept
}
