import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

const MessagePart = Schema.Union([
  Schema.TaggedStruct('Text', { text: Schema.String }),
  Schema.TaggedStruct('ToolCall', { callId: Schema.String, tool: Schema.String, input: Schema.Json }),
  Schema.TaggedStruct('ToolResult', { callId: Schema.String, output: Schema.Json, isError: Schema.Boolean }),
  Schema.TaggedStruct('AttachmentRef', {
    uri: Schema.String,
    mediaType: Schema.String,
    name: Schema.optionalKey(Schema.String),
    size: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct('Extension', { kind: Schema.String, data: Schema.Json }),
])

const SideMessage = Schema.Struct({
  id: Schema.String,
  seq: Schema.Int,
  author: Schema.Struct({ id: Schema.String }),
  parts: Schema.Array(MessagePart),
})

const SideChat = Schema.Struct({ threadId: Schema.String, parentThreadId: Schema.String, title: Schema.String, parentSeq: Schema.Int })

/** `threads.side.open` answers the side chat and its transcript: the screen's rows are that transcript. */
const Opened = Schema.Struct({ sideChat: SideChat, messages: Schema.Array(SideMessage) })

const Asked = Schema.Struct({ sideChat: SideChat, messageId: Schema.String, runId: Schema.String, state: Schema.String })

const Promoted = Schema.Struct({ threadId: Schema.String, note: Schema.Struct({ id: Schema.String, seq: Schema.Int }) })

const RowKey = Schema.Struct({ parentThreadId: Schema.String, messageId: Schema.NullOr(Schema.String) })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

const textOf = (message: Schema.Schema.Type<typeof SideMessage>) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join(' ')

/** One row per message, oldest first, under a first row that says what this side chat is about. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const opened = ScreenSpecs.decode(Opened, output)
  const summary: ScreenRow = {
    key: opened.sideChat.threadId,
    label: `◧ ${opened.sideChat.title}`,
    detail: `reads to seq ${opened.sideChat.parentSeq} · a opens a question`,
    section: 'side chat',
    data: { parentThreadId: opened.sideChat.parentThreadId, messageId: null },
  }
  return [
    summary,
    ...opened.messages.map(message => ({
      key: message.id,
      label: `[${message.seq}] ${message.author.id}: ${textOf(message).split('\n').at(-1) ?? ''}`,
      detail: `${message.parts.length} part(s)`,
      section: 'side chat',
      data: { parentThreadId: opened.sideChat.parentThreadId, messageId: message.id },
    })),
  ]
}

const askedText = (output: Schema.Json) => {
  const asked = ScreenSpecs.decode(Asked, output)
  return `asked in ${asked.sideChat.threadId} · run ${asked.runId} (${asked.state})`
}

const promotedText = (output: Schema.Json) => {
  const promoted = ScreenSpecs.decode(Promoted, output)
  return `promoted into ${promoted.threadId} · note seq ${promoted.note.seq}`
}

/** A side chat about the open thread: a opens a question, p copies a chosen answer into the thread. */
/** The screen module the manifest's `tui` row loads; its id, title and slash must match that row. */
const sideChatScreen: ScreenSpec = {
  id: 'side-chat',
  title: 'Side chat',
  slash: 'side',
  load: { operation: 'threads.side.open', input: context => ({ thread: context.thread ?? '' }) },
  rows,
  actions: [
    {
      key: 'a',
      label: 'Ask in the side chat',
      operation: 'threads.side.ask',
      input: row => ({ thread: keyOf(row).parentThreadId, text: '' }),
      confirm: false,
      after: 'form',
      format: askedText,
    },
    {
      key: 'p',
      label: 'Promote the answer into the thread',
      operation: 'threads.side.promote',
      input: row => ({ thread: keyOf(row).parentThreadId, messageId: keyOf(row).messageId ?? '' }),
      confirm: true,
      after: 'result',
      format: promotedText,
    },
  ],
}

export default sideChatScreen
