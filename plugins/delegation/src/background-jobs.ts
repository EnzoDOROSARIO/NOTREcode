import { TextKit } from '@notrecode/runtime-contracts/text'
import type { Message } from '@notrecode/threads/contracts'
import { Option, Schema } from 'effect'
import { oneLine } from './turn-children.ts'

/**
 * A thread's background commands for its context column (owner 2026-12-14: "you said a background job started but I see
 * it nowhere"). A CLI starts one with a `Bash` call that asks for `run_in_background`, or a `Monitor` call; its first
 * result only says it started, and the `task_notification` that ends it is mapped to a second result of that same call
 * carrying a `status`. A command that held its turn too long is moved to the background by the CLI itself: its call asked for
 * nothing, and its first result says it was moved. So a call with no such result still runs, read from the thread alone: no process is asked.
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

/** A command's printed result as Claude Code's calls carry it: one text, or text blocks. */
const Printed = Schema.Union([
  Schema.Struct({ text: Schema.String }),
  Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })) }),
])
const decodePrinted = Schema.decodeUnknownOption(Printed)

/** How long a finished command stays in the card after it ended, so its outcome is seen before it goes. */
export const finishedLingerMs = 10 * 60_000

interface BackgroundJob {
  readonly callId: string
  /** The command on one line, or its description when the call names one. */
  readonly name: string
  /** The command itself on one line, when the name is its description. */
  readonly command: string
  readonly mark: 'running' | 'passed' | 'failed' | 'unknown'
  readonly startedAt: number
  /** While it runs, its live timer; null once ended or unknown. */
  readonly since: number | null
  /** What it ended with (the notification's summary), else its status; `''` while it runs. */
  readonly result: string
  /** Its right-hand line: `exit 0 · 4m 10s`, `stopped · 12s`, `No end reported` when nobody reports one, `''` while it runs. */
  readonly outcome: string
}

/** The words an ended command's outcome opens with: its exit code, else a status other than `completed`, else nothing. */
const exitOf = (summary: string, status: string): string => {
  const exit = /exit code (\d+)/u.exec(summary)
  if (exit !== null) return `exit ${exit[1] ?? ''}`
  return status === 'completed' ? '' : status
}

/**
 * The line Claude Code ends a foreground command's result with when it moved it (2.1.354), after the output so far: its
 * own move after a while names the wait, and one it was asked for (a person's message, Ctrl+B) says who asked.
 */
const movedLine = /(?:^|\n)Command (?:[^\n]{0,80}moved to the background \(ID: |was manually backgrounded by user with ID: )/u

const wasMoved = (output: Option.Option<typeof Printed.Type>): boolean =>
  Option.match(output, {
    onNone: () => false,
    onSome: printed => ('text' in printed ? movedLine.test(printed.text) : printed.content.some(block => movedLine.test(block.text ?? ''))),
  })

const launchOf = (part: Extract<Message['parts'][number], { readonly _tag: 'ToolCall' }>, moved: boolean) => {
  if (part.tool === 'Monitor') {
    const input = decodeBash(part.input)
    const command = Option.match(input, { onNone: () => '', onSome: value => value.command ?? '' })
    const description = Option.match(input, { onNone: () => '', onSome: value => value.description ?? '' })
    return { command, description }
  }
  if (part.tool !== 'Bash') return undefined
  const input = decodeBash(part.input)
  if (Option.isNone(input) || (input.value.run_in_background !== true && !moved)) return undefined
  return { command: input.value.command ?? '', description: input.value.description ?? '' }
}

/** The thread's background commands, running first then newest first; ended ones only within `finishedLingerMs` of `now`. */
const of = (messages: ReadonlyArray<Message>, now: number, followed: boolean): ReadonlyArray<BackgroundJob> => {
  // A job whose end can no longer be reported (no run of the thread is active to wake and post it) stops showing a
  // growing timer: it reads `No end reported` and leaves on the same linger as an ended one, counted from the thread's
  // last message.
  const lastAt = messages.at(-1)?.at ?? now
  const moved = new Set<string>()
  const ends = new Map<string, { readonly status: string; readonly summary: string; readonly at: number }>()
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag !== 'ToolResult') continue
      if (wasMoved(decodePrinted(part.output))) moved.add(part.callId)
      const ended = decodeEnded(part.output)
      if (Option.isSome(ended)) ends.set(part.callId, { status: ended.value.status, summary: ended.value.summary ?? '', at: message.at })
    }
  const jobs: Array<BackgroundJob> = []
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag !== 'ToolCall') continue
      const launch = launchOf(part, moved.has(part.callId))
      if (launch === undefined) continue
      const end = ends.get(part.callId)
      if (end !== undefined && now - end.at > finishedLingerMs) continue
      const unreported = end === undefined && !followed
      if (unreported && now - lastAt > finishedLingerMs) continue
      const command = oneLine(launch.command, 120)
      jobs.push({
        callId: part.callId,
        name: oneLine(launch.description, 80) || command || part.tool,
        command: launch.description === '' ? '' : command,
        mark: end === undefined ? (unreported ? 'unknown' : 'running') : end.status === 'completed' ? 'passed' : 'failed',
        startedAt: message.at,
        since: end === undefined && !unreported ? message.at : null,
        result: end === undefined ? '' : oneLine(end.summary, 160) || end.status,
        outcome:
          end === undefined
            ? unreported
              ? 'No end reported'
              : ''
            : [exitOf(end.summary, end.status), TextKit.elapsed({ since: message.at, now: end.at })].filter(piece => piece !== '').join(' · '),
      })
    }
  return jobs.toSorted((a, b) => Number(b.mark === 'running') - Number(a.mark === 'running') || b.startedAt - a.startedAt)
}

export class BackgroundJobs {
  static readonly of = of
}
