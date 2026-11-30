import { type Message as ThreadMessage, ModelChanges, modelChangePartKind } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'
import type { Json } from 'effect/Schema'

/** Where a tool call stands, from its result part or the live `agent.events` of the running turn. */
const ToolStatus = Schema.Literals(['running', 'approval', 'done', 'failed', 'idle'])
type ToolStatus = typeof ToolStatus.Type

const toolRowFields = {
  callId: Schema.String,
  tool: Schema.String,
  input: Schema.Json,
  result: Schema.UndefinedOr(Schema.Struct({ output: Schema.Json, isError: Schema.Boolean })),
  status: ToolStatus,
}
export const ToolRow = Schema.TaggedStruct('Tool', toolRowFields)
export type ToolRow = typeof ToolRow.Type

/** An attached file as the timeline draws it: a thumbnail for images, a chip for the rest. */
export const FileRef = Schema.Struct({ uri: Schema.String, name: Schema.String, mediaType: Schema.String, size: Schema.UndefinedOr(Schema.Number) })
export type FileRef = typeof FileRef.Type

/** A steering message's delivery, from `agent.events` `SteerDelivery`: queued → delivered → applied. */
export const SteerStatus = Schema.Struct({ state: Schema.Literals(['queued', 'delivered', 'applied']), mode: Schema.Literals(['next-step', 'now']) })
export type SteerStatus = typeof SteerStatus.Type

/**
 * The resolved author a renderer draws (`participant-chip.ts`): name, kind badge, initials and the fallback color, plus
 * the avatar once cached. The subset of `participants.resolve`'s `Profile` a renderer needs, decoded at the call site,
 * so the web app renders names whether or not the plugin is installed.
 */
export const AuthorName = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(['human', 'agent', 'device', 'peer', 'service']),
  initials: Schema.String,
  color: Schema.Literals(['cobalt', 'green', 'ink']),
  /** The avatar as a `data:` URL, read from `participants.avatar` and kept on the page; absent renders the initials. */
  avatar: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
})
export type AuthorName = typeof AuthorName.Type

/** One row the timeline draws, as data: what `timelineItems` answers and the Effect UI timeline decodes. */
export const TimelineItem = Schema.Union([
  Schema.TaggedStruct('User', {
    key: Schema.String,
    messageId: Schema.String,
    author: Schema.UndefinedOr(Schema.String),
    /** The resolved author behind `author`, when the caller passed `names`: the chip draws it. */
    authorName: Schema.UndefinedOr(AuthorName),
    text: Schema.String,
    steer: Schema.UndefinedOr(SteerStatus),
    files: Schema.Array(FileRef),
  }),
  Schema.TaggedStruct('Prose', {
    key: Schema.String,
    /** The posted message it is part of; `''` for the streamed preview. */
    messageId: Schema.String,
    author: Schema.UndefinedOr(Schema.String),
    authorName: Schema.UndefinedOr(AuthorName),
    text: Schema.String,
    live: Schema.Boolean,
  }),
  Schema.TaggedStruct('Tool', { ...toolRowFields, key: Schema.String }),
  Schema.TaggedStruct('Notice', { key: Schema.String, text: Schema.String }),
  /** After the last item of a finished agent turn: where plugins draw the turn's summary (`timeline.turn.footer`). */
  Schema.TaggedStruct('TurnEnd', { key: Schema.String, runId: Schema.String }),
])
export type Item = typeof TimelineItem.Type

interface LiveStep {
  readonly runId: string
  readonly step: number
  readonly text: string
  readonly calls: ReadonlyArray<{ readonly callId: string; readonly operationId: string; readonly input: Json }>
}

export interface TimelineInput {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly live: LiveStep
  readonly toolStatus: Readonly<Record<string, 'running' | 'approval' | 'done' | 'failed'>>
  /** The local participant: their messages carry no name. */
  readonly me: string
  /** The default agent's participant id: its messages carry no name either. */
  readonly defaultAuthor: string
  readonly busy: boolean
  /** Steering messages by message id. */
  readonly steers?: Readonly<Record<string, SteerStatus>>
  /**
   * Display names by participant id, from `participants.resolve` (at most 200 ids per call). Optional: a caller that
   * passes nothing renders exactly the labels it rendered before the participants plugin existed, and the chip only
   * draws where a name resolved.
   */
  readonly names?: ReadonlyMap<string, AuthorName>
}

/** The loop stamps each step's message with `{ runId, step }` under this extension kind. */
const stepKind = 'agent.step'
const compactionKind = 'agent.compaction'
const StepStamp = Schema.Struct({ runId: Schema.String, step: Schema.Number })
const decodeStamp = Schema.decodeUnknownOption(StepStamp)

const stampOf = (message: ThreadMessage) => {
  for (const part of message.parts) if (part._tag === 'Extension' && part.kind === stepKind) return Option.getOrUndefined(decodeStamp(part.data))
  return undefined
}

/**
 * A stamped step's tool row keeps one key from the live step to its posted message: the row is the same row, so its
 * open disclosure and the focus on its head stay. The run and step are in it because a provider reuses a call id
 * across steps and runs. A message with no stamp (an external harness's step) falls back to the part it sits at.
 */
const toolKey = (stamp: { readonly runId: string; readonly step: number } | undefined, callId: string, fallback: string): string =>
  stamp === undefined ? fallback : `tool:${stamp.runId}:${stamp.step}:${callId}`

/** Whether the live step's durable message has arrived, so the streamed preview gives way to it. */
const livePosted = (messages: ReadonlyArray<ThreadMessage>, live: LiveStep): boolean =>
  messages.some(message => {
    const stamp = stampOf(message)
    return stamp !== undefined && stamp.runId === live.runId && stamp.step === live.step
  })

const nameOf = (id: string, names: ReadonlyMap<string, AuthorName> | undefined): string => names?.get(id)?.name ?? id.replace(/^agent:/, '')

/**
 * Who the author acts for, when that is someone else: the last hop of its message chain, the person at the root. A
 * chain that ends at the author or at me names nobody.
 */
const principalNameOf = (message: ThreadMessage, me: string, names: ReadonlyMap<string, AuthorName> | undefined): string | undefined => {
  const principal = message.chain?.at(-1)
  if (principal === undefined || principal.id === message.author.id || principal.id === me) return undefined
  return nameOf(principal.id, names)
}

/**
 * The thread as rows to draw: user bubbles, assistant prose, one row per tool call with its result folded in, and the
 * running step's streamed text and calls until its message is posted. Seq numbers, step stamps and ids stay out, except
 * in a row's key, which names the call's step so live and posted rows are one row (`toolKey`).
 */
export const timelineItems = (input: TimelineInput): ReadonlyArray<Item> => {
  const callKey = (stamp: { readonly runId: string; readonly step: number } | undefined, callId: string) => toolKey(stamp, callId, callId)
  const results = new Map<string, { readonly output: Json; readonly isError: boolean }>()
  for (const message of input.messages)
    for (const part of message.parts)
      if (part._tag === 'ToolResult') results.set(callKey(stampOf(message), part.callId), { output: part.output, isError: part.isError })

  const statusOf = (key: string, callId: string): ToolStatus => {
    const result = results.get(key)
    if (result !== undefined) return result.isError ? 'failed' : 'done'
    return input.toolStatus[callId] ?? (input.busy ? 'running' : 'idle')
  }

  const items: Array<Item> = []
  // The turn the agent rows so far belong to: a human message or another run's step ends it.
  let turn = ''
  // The call ids that turn already drew, so the live preview never draws one twice.
  const drawn = new Set<string>()
  const endTurn = () => {
    if (turn !== '') items.push({ _tag: 'TurnEnd', key: `turn:${turn}`, runId: turn })
    turn = ''
    drawn.clear()
  }
  for (const message of input.messages) {
    const isHuman = message.author.kind === 'human'
    const stamp = isHuman ? undefined : stampOf(message)
    const runId = stamp?.runId ?? ''
    if (runId !== turn) endTurn()
    turn = runId
    const named = isHuman ? message.author.id !== input.me : message.author.id !== input.defaultAuthor
    const principal = principalNameOf(message, input.me, input.names)
    let author: string | undefined = named ? nameOf(message.author.id, input.names) : undefined
    let authorName: AuthorName | undefined = named ? input.names?.get(message.author.id) : undefined
    if (author !== undefined && principal !== undefined) author = `${author} for ${principal}`
    if (isHuman) {
      const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
      const files = message.parts.flatMap(part =>
        part._tag === 'AttachmentRef' ? [{ uri: part.uri, name: part.name ?? part.uri, mediaType: part.mediaType, size: part.size }] : [],
      )
      if (text.trim() !== '' || files.length > 0)
        items.push({ _tag: 'User', key: message.id, messageId: message.id, author, authorName, text, steer: input.steers?.[message.id], files })
      continue
    }
    message.parts.forEach((part, index) => {
      const key = `${message.id}:${index}`
      if (part._tag === 'Text' && part.text.trim() !== '') {
        items.push({ _tag: 'Prose', key, messageId: message.id, author, authorName, text: part.text, live: false })
        author = undefined
        authorName = undefined
      }
      if (part._tag === 'ToolCall') {
        drawn.add(callKey(stamp, part.callId))
        items.push({
          _tag: 'Tool',
          key: toolKey(stamp, part.callId, key),
          callId: part.callId,
          tool: part.tool,
          input: part.input,
          result: results.get(callKey(stamp, part.callId)),
          status: statusOf(callKey(stamp, part.callId), part.callId),
        })
      }
      if (part._tag === 'Extension' && part.kind === compactionKind) items.push({ _tag: 'Notice', key, text: 'Context compacted' })
      if (part._tag === 'Extension' && part.kind === modelChangePartKind) {
        const change = ModelChanges.decode(part.data)
        if (change !== undefined) items.push({ _tag: 'Notice', key, text: ModelChanges.describe(change) })
      }
    })
  }

  // The last turn is finished unless it is the one still running.
  const running = input.busy ? input.live.runId : ''
  // A trailing turn nobody stamped (an external harness's step) is still the one running, so its rows stay deduped.
  if (turn !== running && turn !== '') endTurn()
  // A human message inside a run (a steer, a request for changes) splits it into segments: its footer follows the last
  // one only, never a run still going, so the run's footer slot is drawn once per timeline.
  const lastEnd = new Map<string, number>()
  items.forEach((item, index) => {
    if (item._tag === 'TurnEnd') lastEnd.set(item.runId, index)
  })
  const shown = items.filter((item, index) => item._tag !== 'TurnEnd' || (item.runId !== running && lastEnd.get(item.runId) === index))
  if (input.live.runId !== '' && !livePosted(input.messages, input.live)) {
    if (input.live.text !== '')
      shown.push({ _tag: 'Prose', key: 'live', messageId: '', author: undefined, authorName: undefined, text: input.live.text, live: true })
    for (const call of input.live.calls)
      if (!drawn.has(callKey(input.live, call.callId)) && !drawn.has(call.callId))
        shown.push({
          _tag: 'Tool',
          key: toolKey(input.live, call.callId, `live:${call.callId}`),
          callId: call.callId,
          tool: call.operationId,
          input: call.input,
          result: results.get(callKey(input.live, call.callId)),
          status: statusOf(callKey(input.live, call.callId), call.callId),
        })
  }
  return shown
}

/** Rows a thread draws at first; "Show earlier messages" adds as many again. */
export const timelinePage = 80
/** The last `shown` rows (the live step included, it is last) and how many earlier ones are hidden. */
export const windowItems = (options: { readonly items: ReadonlyArray<Item>; readonly shown: number }) => ({
  items: options.items.slice(Math.max(0, options.items.length - options.shown)),
  earlier: Math.max(0, options.items.length - options.shown),
})
