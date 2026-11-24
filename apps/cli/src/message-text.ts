import type { Message, MessagePart } from '@maocode/threads/contracts'
import { formats } from './format.ts'

/** One part as a terminal line fragment: text verbatim, everything else as a bracketed marker. */
const partText = (part: MessagePart): string => {
  switch (part._tag) {
    case 'Text':
      return part.text
    case 'ToolCall':
      return `[tool ${part.tool}]`
    case 'ToolResult':
      return `[${part.isError ? 'tool error' : 'tool result'} ${part.callId}]`
    case 'AttachmentRef':
      return `[attachment ${part.name ?? part.uri}]`
    case 'Extension':
      return `[${part.kind}]`
  }
}

/** `agent:default`, `human:alice`: an id that already starts with its kind is not prefixed twice (dogfooding F20: `agent:agent:default`). */
const authorOf = (message: Message): string =>
  message.author.id.startsWith(`${message.author.kind}:`) ? message.author.id : `${message.author.kind}:${message.author.id}`

/** `seq  kind:id  text`: the line `threads show`, `threads messages` and `threads tail` print per message. */
const line = (message: Message): string => `${message.seq}\t${authorOf(message)}\t${message.parts.map(partText).join(' ')}`

/** Like `line`, with the time first: a tail is read as it happens. */
const timedLine = (message: Message): string => `${formats.isoTime(message.at)}\t${line(message)}`

/** Message rendering shared by the thread commands. */
export const messageText = { authorOf, line, partText, timedLine }
