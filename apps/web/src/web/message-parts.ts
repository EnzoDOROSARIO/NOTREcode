import type { Message, MessagePart } from '@maocode/threads/contracts'
import type { Html, HtmlBuilder } from 'foldkit/html'

const partView = <Outer>(part: MessagePart, h: HtmlBuilder<Outer>): Html => {
  switch (part._tag) {
    case 'Text':
      return h.p([h.Class('part-text')], [part.text])
    case 'ToolCall':
      return h.pre([h.Class('part-tool-call')], [`tool ${part.tool} ${JSON.stringify(part.input)}`])
    case 'ToolResult':
      return h.pre(
        [h.Class(part.isError ? 'part-tool-result is-error' : 'part-tool-result')],
        [`${part.isError ? 'error' : 'result'} ${part.callId}: ${JSON.stringify(part.output)}`],
      )
    case 'AttachmentRef':
      return h.p([h.Class('part-attachment')], [`attachment ${part.name ?? part.uri} (${part.mediaType})`])
    case 'Extension':
      return h.p([h.Class('part-extension')], [part.kind])
  }
}

/** One message as a keyed article: its author, then one block per part. */
export const messageView = <Outer>(message: Message, h: HtmlBuilder<Outer>): Html =>
  h.keyed('article')(
    message.id,
    [h.Class('message'), h.Id(`message-${message.id}`)],
    [h.p([h.Class('message-author')], [`${message.author.id} · #${message.seq}`]), ...message.parts.map(part => partView(part, h))],
  )
