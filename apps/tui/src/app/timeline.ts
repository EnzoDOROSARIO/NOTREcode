// Ported from apps/web/src/web/timeline.ts (this repository, MIT): the TUI and the web build the same rows from a thread.
import type { Message as ThreadMessage } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'

/** Where a tool call stands, from its result part or the live `agent.events` of the running turn. */
type ToolStatus = 'running' | 'approval' | 'done' | 'failed' | 'idle'

/** A steering message's delivery, from `agent.events` `SteerDelivery`: queued → delivered → applied. */
export interface SteerStatus {
  readonly state: 'queued' | 'delivered' | 'applied'
  readonly mode: 'next-step' | 'now'
}

export type Item =
  | {
      readonly _tag: 'User'
      readonly key: string
      readonly author: string | undefined
      readonly text: string
      readonly steer: SteerStatus | undefined
      /** Attached files, drawn as chips: name, type and size. */
      readonly files: ReadonlyArray<{ readonly name: string; readonly mediaType: string; readonly size: number | undefined }>
    }
  | { readonly _tag: 'Prose'; readonly key: string; readonly author: string | undefined; readonly text: string; readonly live: boolean }
  | {
      readonly _tag: 'Tool'
      readonly key: string
      readonly callId: string
      readonly tool: string
      readonly input: Schema.Json
      readonly result: { readonly output: Schema.Json; readonly isError: boolean } | undefined
      readonly status: ToolStatus
    }
  | { readonly _tag: 'Notice'; readonly key: string; readonly text: string }

export interface LiveStep {
  readonly runId: string
  readonly step: number
  readonly text: string
  readonly calls: ReadonlyArray<{ readonly callId: string; readonly operationId: string; readonly input: Schema.Json }>
}

export const emptyLive: LiveStep = { runId: '', step: 0, text: '', calls: [] }

export interface TimelineInput {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly live: LiveStep
  readonly toolStatus: Readonly<Record<string, 'running' | 'approval' | 'done' | 'failed'>>
  /** The local participant: their messages carry no name. */
  readonly me: string
  readonly busy: boolean
  readonly steers: Readonly<Record<string, SteerStatus>>
  /**
   * Display names by participant id, from `participants.resolve` (at most 200 ids per call). Optional: without it the
   * timeline prints the ids it always printed, and passing it never changes a row whose name equals that id.
   */
  readonly names?: ReadonlyMap<string, string>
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

const livePosted = (messages: ReadonlyArray<ThreadMessage>, live: LiveStep): boolean =>
  messages.some(message => {
    const stamp = stampOf(message)
    return stamp !== undefined && stamp.runId === live.runId && stamp.step === live.step
  })

const nameOf = (id: string, names: ReadonlyMap<string, string> | undefined): string => names?.get(id) ?? id.replace(/^agent:/u, '')

/**
 * The thread as rows to draw: user messages, assistant prose, one row per tool call with its result folded in, and the
 * running step's streamed text and calls until its message is posted.
 */
export const timelineItems = (input: TimelineInput): ReadonlyArray<Item> => {
  const results = new Map<string, { readonly output: Schema.Json; readonly isError: boolean }>()
  for (const message of input.messages)
    for (const part of message.parts) if (part._tag === 'ToolResult') results.set(part.callId, { output: part.output, isError: part.isError })

  const statusOf = (callId: string): ToolStatus => {
    const result = results.get(callId)
    if (result !== undefined) return result.isError ? 'failed' : 'done'
    return input.toolStatus[callId] ?? (input.busy ? 'running' : 'idle')
  }

  const items: Array<Item> = []
  for (const message of input.messages) {
    if (message.author.kind === 'human') {
      const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
      const files = message.parts.flatMap(part =>
        part._tag === 'AttachmentRef' ? [{ name: part.name ?? part.uri, mediaType: part.mediaType, size: part.size }] : [],
      )
      const author = message.author.id === input.me ? undefined : message.author.id
      if (text.trim() !== '' || files.length > 0) items.push({ _tag: 'User', key: message.id, author, text, steer: input.steers[message.id], files })
      continue
    }
    const author = nameOf(message.author.id, input.names)
    message.parts.forEach((part, index) => {
      const key = `${message.id}:${index}`
      if (part._tag === 'Text' && part.text.trim() !== '') items.push({ _tag: 'Prose', key, author, text: part.text, live: false })
      if (part._tag === 'ToolCall')
        items.push({
          _tag: 'Tool',
          key,
          callId: part.callId,
          tool: part.tool,
          input: part.input,
          result: results.get(part.callId),
          status: statusOf(part.callId),
        })
      if (part._tag === 'Extension' && part.kind === compactionKind) items.push({ _tag: 'Notice', key, text: 'Context compacted' })
    })
  }

  if (input.live.runId !== '' && !livePosted(input.messages, input.live)) {
    if (input.live.text !== '') items.push({ _tag: 'Prose', key: 'live', author: undefined, text: input.live.text, live: true })
    for (const call of input.live.calls)
      items.push({
        _tag: 'Tool',
        key: `live:${call.callId}`,
        callId: call.callId,
        tool: call.operationId,
        input: call.input,
        result: results.get(call.callId),
        status: statusOf(call.callId),
      })
  }
  return items
}
