import type { RunSummary } from '@notrecode/runs/contracts'
import type { Message, Thread } from '../contracts.ts'
import { isoTime } from '@notrecode/cli-plugin'
import { type AuthorNames, messageText } from './message-text.ts'
import { Option, Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * A thread digest: who took part, one line per turn, tool and file counts, the final state and what needs attention.
 * Derived only from the thread, its messages and its newest run, with no model call, so the same thread always gives
 * the same digest (plan 13 open question 3, decided as a read composition). Pure: the command does the reads.
 */

interface DigestParticipant {
  readonly participant: string
  readonly messages: number
}

interface DigestTurn {
  /** 1-based position in the thread. */
  readonly index: number
  readonly fromSeq: number
  readonly toSeq: number
  /** Who opened the turn; `null` when the thread starts with agent messages. */
  readonly author: string | null
  readonly prompt: string | null
  readonly toolCalls: number
  readonly toolErrors: number
  /** Tool names in call order, deduplicated. */
  readonly tools: ReadonlyArray<string>
  /** The last text the agent wrote in the turn. */
  readonly answer: string | null
}

interface DigestToolCount {
  readonly tool: string
  readonly calls: number
  readonly errors: number
}

interface DigestFile {
  readonly path: string
  readonly tools: ReadonlyArray<string>
}

interface DigestRun {
  readonly runId: string
  readonly state: RunSummary['state']
  readonly reason: string | null
  readonly pendingApproval: string | null
  /** Held back for its project's own settings: why, and the command that runs it there. */
  readonly held?: NonNullable<RunSummary['held']>
}

export interface ThreadDigest {
  readonly thread: {
    readonly id: string
    readonly title: string
    readonly project: string | null
    readonly createdAt: number
    readonly updatedAt: number
    readonly archived: boolean
  }
  readonly participants: ReadonlyArray<DigestParticipant>
  readonly turns: ReadonlyArray<DigestTurn>
  readonly tools: ReadonlyArray<DigestToolCount>
  readonly files: ReadonlyArray<DigestFile>
  readonly state: {
    readonly messages: number
    readonly lastSeq: number | null
    readonly lastAt: number | null
    readonly lastAuthor: string | null
    readonly run: DigestRun | null
    /** Tool calls that never got a result (a crash, an interrupt, or a call still running). */
    readonly unansweredCalls: number
  }
  /** Deterministic heuristics, each with the command that acts on it. */
  readonly attention: ReadonlyArray<string>
  /** More messages exist than the digest read. */
  readonly truncated: boolean
}

/** The widest a one-line excerpt may be, in terminal cells (a CJK or emoji character is two). */
const excerptLength = 80

/** One line, at most `excerptLength` cells: digests are read on a terminal, and a wide character takes two cells. */
const excerpt = (text: string): string => messageText.fitCells(text.replace(/\s+/gu, ' ').trim(), excerptLength)

const who = messageText.authorOf

const textOf = (message: Message): string =>
  message.parts
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join(' ')
    .trim()

/** The path-shaped fields file tools take; any tool whose input names a file counts as touching it. */
const PathInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  filePath: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
})
const decodePathInput = Schema.decodeUnknownOption(PathInput)

const pathsOf = (input: typeof Schema.Json.Type): ReadonlyArray<string> =>
  Option.match(decodePathInput(input), {
    onNone: () => [],
    onSome: fields =>
      [fields.path, fields.file_path, fields.filePath, ...(fields.paths ?? [])].filter((each): each is string => each !== undefined && each.length > 0),
  })

const toolCallsIn = (messages: ReadonlyArray<Message>) => messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolCall' ? [part] : [])))

/** Turns open at each message from someone other than an agent (a person, a bot, a webhook); agent messages continue it. */
const splitTurns = (messages: ReadonlyArray<Message>): ReadonlyArray<ReadonlyArray<Message>> => {
  const turns: Array<Array<Message>> = []
  for (const message of messages) {
    const current = turns.at(-1)
    if (current === undefined || message.author.kind !== 'agent') turns.push([message])
    else current.push(message)
  }
  return turns
}

const summarizeTurn = (messages: ReadonlyArray<Message>, index: number, names: AuthorNames | undefined): DigestTurn => {
  const [first] = messages
  const opener = first !== undefined && first.author.kind !== 'agent' ? first : undefined
  const calls = toolCallsIn(messages).map(call => call.tool)
  const errors = messages.flatMap(message => message.parts.filter(part => part._tag === 'ToolResult' && part.isError)).length
  const answer = messages
    .filter(message => message.author.kind === 'agent')
    .map(textOf)
    .findLast(text => text.length > 0)
  const prompt = opener === undefined ? '' : textOf(opener)
  return {
    index,
    fromSeq: first?.seq ?? 0,
    toSeq: messages.at(-1)?.seq ?? 0,
    author: opener === undefined ? null : who(opener, names),
    prompt: opener === undefined ? null : excerpt(prompt.length === 0 ? '(no text)' : prompt),
    toolCalls: calls.length,
    toolErrors: errors,
    tools: [...new Set(calls)],
    answer: answer === undefined ? null : excerpt(answer),
  }
}

const countBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<readonly [string, number]> => {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1)
  return [...counts.entries()]
}

const activeStates: ReadonlyArray<RunSummary['state']> = ['queued', 'running', 'waitingApproval', 'paused']

export interface DigestInput {
  readonly thread: Thread
  readonly messages: ReadonlyArray<Message>
  /** The thread's most recently updated run, if any. */
  readonly run: RunSummary | undefined
  readonly truncated: boolean
  /** Display names by participant id, from `participants.resolve`; omitted prints the ids the digest always printed. */
  readonly names?: AuthorNames
}

export const digestThread = (input: DigestInput): ThreadDigest => {
  const { messages, thread } = input
  const whoOf = (message: Message) => who(message, input.names)
  const calls = toolCallsIn(messages)
  const results = new Map(messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' ? [[part.callId, part] as const] : []))))
  const tools = countBy(calls, call => call.tool)
    .map(([tool, count]) => ({
      tool,
      calls: count,
      errors: calls.filter(call => call.tool === tool && results.get(call.callId)?.isError === true).length,
    }))
    .toSorted((left, right) => right.calls - left.calls || left.tool.localeCompare(right.tool))
  const fileTools = new Map<string, Set<string>>()
  for (const call of calls) for (const path of pathsOf(call.input)) fileTools.set(path, (fileTools.get(path) ?? new Set<string>()).add(call.tool))
  const files = [...fileTools.entries()]
    .map(([path, used]) => ({ path, tools: [...used].toSorted() }))
    .toSorted((left, right) => left.path.localeCompare(right.path))
  const turnMessages = splitTurns(messages)
  const turns = turnMessages.map((turn, index) => summarizeTurn(turn, index + 1, input.names))
  const last = messages.at(-1)
  const run =
    input.run === undefined
      ? null
      : {
          runId: input.run.runId,
          state: input.run.state,
          reason: input.run.reason,
          pendingApproval: input.run.pendingApproval === null ? null : input.run.pendingApproval.reason,
          ...(input.run.held === undefined ? {} : { held: input.run.held }),
        }
  const unansweredCalls = calls.filter(call => !results.has(call.callId)).length
  const active = run !== null && activeStates.includes(run.state)
  const attention: Array<string> = []
  if (run?.state === 'waitingApproval')
    attention.push(`run ${run.runId} waits for approval (${run.pendingApproval ?? 'a tool call'}): notre runs approve ${run.runId}`)
  if (run?.held?.needsYou === true) attention.push(`run ${run.runId} waits for you (${run.held.why}): ${run.held.command}`)
  if (run?.state === 'paused') attention.push(`run ${run.runId} is paused: notre runs resume ${run.runId}`)
  if (run?.state === 'failed') attention.push(`run ${run.runId} failed${run.reason === null ? '' : ` (${excerpt(run.reason)})`}: notre runs retry ${run.runId}`)
  if (!active && unansweredCalls > 0) attention.push(`${unansweredCalls} tool call(s) never got a result: notre runs show ${run?.runId ?? '<run>'}`)
  const lastTurn = turns.at(-1)
  if (lastTurn !== undefined && lastTurn.toolErrors > 0) attention.push(`the last turn had ${lastTurn.toolErrors} failed tool call(s)`)
  const lastTurnCalls = toolCallsIn(turnMessages.at(-1) ?? [])
  for (const [signature, count] of countBy(lastTurnCalls, call => `${call.tool} ${JSON.stringify(call.input)}`))
    if (count >= 3) attention.push(`the same call repeated ${count}× in the last turn: ${excerpt(signature)}`)
  if (!active && last !== undefined && last.author.kind !== 'agent')
    attention.push(`seq ${last.seq} from ${whoOf(last)} has no answer yet: notre chat ${thread.id} "<text>" starts a turn`)
  return {
    thread: {
      id: thread.id,
      title: thread.title,
      project: thread.project,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      archived: thread.archivedAt !== null,
    },
    participants: countBy(messages, whoOf).map(([participant, count]) => ({ participant, messages: count })),
    turns,
    tools,
    files,
    state: {
      messages: messages.length,
      lastSeq: last?.seq ?? null,
      lastAt: last?.at ?? null,
      lastAuthor: last === undefined ? null : whoOf(last),
      run,
      unansweredCalls,
    },
    attention,
    truncated: input.truncated,
  }
}

const turnLine = (turn: DigestTurn): string => {
  const range = turn.fromSeq === turn.toSeq ? `seq ${turn.fromSeq}` : `seq ${turn.fromSeq}–${turn.toSeq}`
  const opener = turn.author === null ? 'agent' : `${turn.author}: "${turn.prompt ?? ''}"`
  const tools =
    turn.toolCalls === 0
      ? ''
      : ` → ${TextKit.plural({ count: turn.toolCalls, one: 'tool call' })} (${turn.tools.join(', ')})${turn.toolErrors === 0 ? '' : `, ${turn.toolErrors} failed`}`
  const answer = turn.answer === null ? '' : ` → "${turn.answer}"`
  return `${turn.index}. ${range} · ${opener}${tools}${answer}`
}

/** The digest as Markdown; sections with nothing to say are left out. */
export const digestMarkdown = (digest: ThreadDigest): string => {
  const { thread, state } = digest
  const header = [
    `# ${thread.title}`,
    '',
    [
      `\`${thread.id}\``,
      `project ${thread.project ?? '(none)'}`,
      `created ${isoTime(thread.createdAt)}`,
      `updated ${isoTime(thread.updatedAt)}`,
      ...(thread.archived ? ['archived'] : []),
    ].join(' · '),
  ]
  const section = (title: string, lines: ReadonlyArray<string>) => (lines.length === 0 ? [] : ['', `## ${title}`, '', ...lines])
  const run = state.run
  const stateLines = [
    run === null
      ? '- no run yet'
      : `- run \`${run.runId}\`: ${run.held === undefined ? run.state : `waiting (${run.held.why})`}${run.reason === null ? '' : ` (${excerpt(run.reason)})`}`,
    state.lastSeq === null || state.lastAt === null
      ? '- no messages yet'
      : `- ${TextKit.plural({ count: state.messages, one: 'message' })}, last seq ${state.lastSeq} by ${state.lastAuthor ?? '?'} at ${isoTime(state.lastAt)}`,
    ...(digest.truncated ? ['- truncated: only the oldest messages were read'] : []),
  ]
  return [
    ...header,
    ...section(
      'Participants',
      digest.participants.map(each => `- ${each.participant}: ${TextKit.plural({ count: each.messages, one: 'message' })}`),
    ),
    ...section('Turns', digest.turns.map(turnLine)),
    ...section(
      'Tools',
      digest.tools.length === 0
        ? []
        : ['| tool | calls | errors |', '| --- | ---: | ---: |', ...digest.tools.map(each => `| ${each.tool} | ${each.calls} | ${each.errors} |`)],
    ),
    ...section(
      'Files touched',
      digest.files.map(file => `- ${file.path} (${file.tools.join(', ')})`),
    ),
    ...section('State', stateLines),
    ...section(
      'Attention',
      digest.attention.map(line => `- ${line}`),
    ),
  ].join('\n')
}
