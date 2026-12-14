import type { Message } from '@notrecode/threads/contracts'
import { Option, Schema } from 'effect'
import { oneLine } from './turn-children.ts'

/**
 * A thread's background commands for its context column (owner 2026-12-14: "you said a background job started but I see
 * it nowhere"). A CLI starts one with a `Bash` call that asks for `run_in_background`, or a `Monitor` call; its first
 * result only says it started, and the `task_notification` that ends it is mapped to a second result of that same call
 * carrying a `status`. So a call with no such result still runs, read from the thread alone: no process is asked.
 */

const BashInput = Schema.Struct({
  command: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  run_in_background: Schema.optionalKey(Schema.Boolean),
})
const decodeBash = Schema.decodeUnknownOption(BashInput)

/** The end of a background command: the `task_notification` the runtime maps to its call's result. */
const Ended = Schema.Struct({ status: Schema.String, summary: Schema.optionalKey(Schema.NullOr(Schema.String)) })
const decodeEnded = Schema.decodeUnknownOption(Ended)

/** How long a finished command stays in the card after it ended, so its outcome is seen before it goes. */
export const finishedLingerMs = 10 * 60_000

interface BackgroundJob {
  readonly callId: string
  /** The command on one line, or its description when the call names one. */
  readonly name: string
  /** The command itself on one line, when the name is its description. */
  readonly command: string
  readonly mark: 'running' | 'passed' | 'failed'
  readonly startedAt: number
  /** While it runs, its live timer; null once ended. */
  readonly since: number | null
  /** What it ended with (the notification's summary), else its status; `''` while it runs. */
  readonly result: string
}

const launchOf = (part: Extract<Message['parts'][number], { readonly _tag: 'ToolCall' }>) => {
  if (part.tool === 'Monitor') {
    const input = decodeBash(part.input)
    const command = Option.match(input, { onNone: () => '', onSome: value => value.command ?? '' })
    const description = Option.match(input, { onNone: () => '', onSome: value => value.description ?? '' })
    return { command, description }
  }
  if (part.tool !== 'Bash') return undefined
  const input = decodeBash(part.input)
  if (Option.isNone(input) || input.value.run_in_background !== true) return undefined
  return { command: input.value.command ?? '', description: input.value.description ?? '' }
}

/** The thread's background commands, running first then newest first; ended ones only within `finishedLingerMs` of `now`. */
const of = (messages: ReadonlyArray<Message>, now: number): ReadonlyArray<BackgroundJob> => {
  const ends = new Map<string, { readonly status: string; readonly summary: string; readonly at: number }>()
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag !== 'ToolResult') continue
      const ended = decodeEnded(part.output)
      if (Option.isSome(ended)) ends.set(part.callId, { status: ended.value.status, summary: ended.value.summary ?? '', at: message.at })
    }
  const jobs: Array<BackgroundJob> = []
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag !== 'ToolCall') continue
      const launch = launchOf(part)
      if (launch === undefined) continue
      const end = ends.get(part.callId)
      if (end !== undefined && now - end.at > finishedLingerMs) continue
      const command = oneLine(launch.command, 120)
      jobs.push({
        callId: part.callId,
        name: oneLine(launch.description, 80) || command || part.tool,
        command: launch.description === '' ? '' : command,
        mark: end === undefined ? 'running' : end.status === 'completed' ? 'passed' : 'failed',
        startedAt: message.at,
        since: end === undefined ? message.at : null,
        result: end === undefined ? '' : oneLine(end.summary, 160) || end.status,
      })
    }
  return jobs.toSorted((a, b) => Number(b.mark === 'running') - Number(a.mark === 'running') || b.startedAt - a.startedAt)
}

export class BackgroundJobs {
  static readonly of = of
}
