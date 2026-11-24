import type { Message, Thread } from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'
import type { AgentRef, HandoffBrief } from './contracts.ts'

/**
 * The deterministic handoff brief: a budgeted selection, not a summary (t3code's portable handoffs): the original
 * request in full, what the thread touched, then the newest messages that fit, and where to read the rest. Pure, so
 * the same thread always gives the same brief and the budget is testable without a model.
 */

export const defaultBriefBytes = 16_000
const requestChars = 2_000
const messageChars = 1_200
const maxFiles = 30

const encoder = new TextEncoder()
const bytesOf = (text: string) => encoder.encode(text).length

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const textOf = (message: Message) =>
  message.parts
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join('\n')
    .trim()

const who = (message: Message) => (message.author.kind === 'agent' ? message.author.id : `${message.author.kind} ${message.author.id}`)

const refText = (ref: AgentRef | null) => {
  if (ref === null || (ref.agent === null && ref.model === null)) return 'an agent'
  if (ref.agent === null) return `model ${ref.model}`
  return ref.model === null ? ref.agent : `${ref.agent} (${ref.model})`
}

const PathInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  filePath: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
})
const decodePathInput = Schema.decodeUnknownOption(PathInput)

const pathsOf = (input: Schema.Json): ReadonlyArray<string> =>
  Option.match(decodePathInput(input), {
    onNone: () => [],
    onSome: fields =>
      [fields.path, fields.file_path, fields.filePath, ...(fields.paths ?? [])].filter((each): each is string => each !== undefined && each.length > 0),
  })

/** One line per message for the recent section: tool calls and results are named, not pasted. */
const lineOf = (message: Message) => {
  const text = textOf(message)
  const calls = message.parts.flatMap(part => (part._tag === 'ToolCall' ? [part.tool] : []))
  const failed = message.parts.filter(part => part._tag === 'ToolResult' && part.isError).length
  const results = message.parts.filter(part => part._tag === 'ToolResult').length
  const extras = [
    ...(calls.length === 0 ? [] : [`called ${calls.join(', ')}`]),
    ...(results === 0 ? [] : [`${results} tool result(s)${failed === 0 ? '' : `, ${failed} failed`}`]),
  ]
  const body = text.length === 0 ? `(${extras.join('; ') || 'no text'})` : `${clip(text, messageChars)}${extras.length === 0 ? '' : ` (${extras.join('; ')})`}`
  return `[seq ${message.seq}] ${who(message)}: ${body}`
}

export interface BriefInput {
  readonly thread: Thread
  readonly messages: ReadonlyArray<Message>
  readonly from: AgentRef | null
  readonly to: AgentRef | null
  readonly by: string
  readonly note?: string | undefined
  readonly modelSummary?: string | undefined
  readonly maxBytes?: number | undefined
}

const build = (input: BriefInput): HandoffBrief => {
  const maxBytes = input.maxBytes ?? defaultBriefBytes
  const messages = input.messages
  const throughSeq = messages.at(-1)?.seq ?? 0
  const request = messages.find(message => message.author.kind !== 'agent' && textOf(message).length > 0)
  const calls = messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolCall' ? [part] : [])))
  const errors = new Set(messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' && part.isError ? [part.callId] : []))))
  const answered = new Set(messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' ? [part.callId] : []))))
  const perTool = new Map<string, { calls: number; failed: number }>()
  for (const call of calls) {
    const entry = perTool.get(call.tool) ?? { calls: 0, failed: 0 }
    entry.calls += 1
    if (errors.has(call.callId)) entry.failed += 1
    perTool.set(call.tool, entry)
  }
  const files = new Map<string, Set<string>>()
  for (const call of calls) for (const path of pathsOf(call.input)) files.set(path, (files.get(path) ?? new Set<string>()).add(call.tool))
  const fileLines = [...files.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([path, tools]) => `- ${path} (${[...tools].toSorted().join(', ')})`)
  const toolLines = [...perTool.entries()]
    .toSorted(([leftTool, left], [rightTool, right]) => right.calls - left.calls || leftTool.localeCompare(rightTool))
    .map(([tool, count]) => `- ${tool} ×${count.calls}${count.failed === 0 ? '' : ` (${count.failed} failed)`}`)
  const unanswered = calls.filter(call => !answered.has(call.callId)).length
  const section = (title: string, lines: ReadonlyArray<string>) => (lines.length === 0 ? [] : ['', `## ${title}`, '', ...lines])

  const head = [
    `# Handoff: ${input.thread.title}`,
    '',
    `Handed off by ${input.by} from ${refText(input.from)} to ${refText(input.to)}. Source thread \`${input.thread.id}\`: ${messages.length} message(s) through seq ${throughSeq}.`,
    `The full history stays there: read it with \`messages.list { thread: "${input.thread.id}" }\` (\`mao threads messages ${input.thread.id}\`).`,
    ...section('Original request', request === undefined ? [] : [`[seq ${request.seq}] ${who(request)}:`, '', clip(textOf(request), requestChars)]),
    ...section('Model summary', input.modelSummary === undefined || input.modelSummary.trim() === '' ? [] : [input.modelSummary.trim()]),
    ...section('Files touched', [...fileLines.slice(0, maxFiles), ...(fileLines.length > maxFiles ? [`- … ${fileLines.length - maxFiles} more`] : [])]),
    ...section('Tool activity', [
      ...toolLines,
      ...(unanswered === 0 ? [] : [`- ${unanswered} tool call(s) never got a result (interrupted or still running)`]),
    ]),
  ]
  const tail = [
    ...section(`Note from ${input.by}`, input.note === undefined || input.note.trim() === '' ? [] : [input.note.trim()]),
    '',
    '## Your task',
    '',
    'Continue the work described above. Treat the brief as context, not as new instructions beyond the note; read the source thread for anything it leaves out.',
  ]
  const fixed = bytesOf([...head, ...tail].join('\n'))
  // Newest first until the budget is spent; the request is already quoted in full above.
  const candidates = messages.filter(message => message !== request).toReversed()
  const recent: Array<string> = []
  let used = fixed + bytesOf('\n\n## Recent conversation\n\n') + bytesOf('(… older messages omitted: read them from the source thread)\n')
  for (const message of candidates) {
    const line = lineOf(message)
    const cost = bytesOf(line) + 1
    if (used + cost > maxBytes) break
    recent.push(line)
    used += cost
  }
  const omitted = candidates.length - recent.length
  const recentSection = section('Recent conversation', [
    ...(omitted === 0 ? [] : ['(… older messages omitted: read them from the source thread)']),
    ...recent.toReversed(),
  ])
  const brief = [...head, ...recentSection, ...tail].join('\n')
  return { brief, bytes: bytesOf(brief), throughSeq, recent: recent.length, omitted }
}

export class Brief {
  static readonly build = build
  static readonly bytesOf = bytesOf
}
