import { TextKit } from '@notrecode/runtime-contracts/text'
import { Schema } from 'effect'
import type { Thread } from '../contracts.ts'
import type { ThreadFacts } from '../facts-contracts.ts'
import { ThreadRow } from './thread-list-helpers.ts'

/**
 * What a thread list row's hover card shows, as plain lines: the machine (only when not this one), the model and account
 * the last turn ran, its state and time, and the thread's usage read once the card opens. Pure, so the preview card
 * stays a thin view and every wording is testable without a browser.
 */

/** The figures a row card uses (`usage.thread`, trimmed to what the card shows). */
export const RowUsage = Schema.Struct({
  turns: Schema.NullOr(Schema.Number),
  steps: Schema.Number,
  tokens: Schema.Number,
  cacheHit: Schema.NullOr(Schema.Number),
  costMicros: Schema.Number,
})
export type RowUsage = typeof RowUsage.Type

interface RowCardLine {
  readonly label: string
  readonly value: string
  readonly tip?: string
}

const turnLine = (input: {
  readonly state: ThreadFacts['state']
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly now: number
}): string => {
  if (input.state === 'working') return input.startedAt === null ? 'Running' : `Running · ${TextKit.elapsed({ since: input.startedAt, now: input.now })}`
  if (input.state === 'waiting')
    return input.startedAt === null ? 'Waiting for you' : `Waiting for you · ${TextKit.elapsed({ since: input.startedAt, now: input.now })}`
  if (input.state === 'failed')
    return input.startedAt !== null && input.endedAt !== null ? `Failed · ${TextKit.duration({ millis: input.endedAt - input.startedAt })}` : 'Failed'
  if (input.startedAt === null || input.endedAt === null) return ''
  return `Done · ${TextKit.duration({ millis: input.endedAt - input.startedAt })} · ${TextKit.age({ at: input.endedAt, now: input.now, style: 'row' })} ago`
}

const usageLines = (input: { readonly usage: RowUsage | null | undefined; readonly remote: boolean; readonly machine: string }): ReadonlyArray<RowCardLine> => {
  if (input.remote) return [{ label: 'Usage', value: input.machine === '' ? 'on another machine' : `on ${input.machine}` }]
  if (input.usage === undefined) return [{ label: 'Usage', value: 'reading…' }]
  if (input.usage === null) return [{ label: 'Usage', value: 'unknown' }]
  const usage = input.usage
  const steps =
    usage.turns === null
      ? TextKit.plural({ count: usage.steps, one: 'step' })
      : `${TextKit.plural({ count: usage.turns, one: 'turn' })} · ${TextKit.plural({ count: usage.steps, one: 'step' })}`
  const tokens = usage.cacheHit === null ? TextKit.tokens(usage.tokens) : `${TextKit.tokens(usage.tokens)} · cache ${Math.round(usage.cacheHit)}%`
  return [
    { label: 'Steps', value: steps },
    { label: 'Tokens', value: tokens },
    ...(usage.costMicros > 0 ? [{ label: 'Cost', value: TextKit.dollars({ micros: usage.costMicros, cents: true }) }] : []),
  ]
}

export const rowCardLines = (input: {
  readonly thread: Thread
  readonly facts: ThreadFacts | undefined
  readonly machine: string
  readonly offline: boolean
  /** `undefined` while the read is out, `null` when it failed or was refused. */
  readonly usage: RowUsage | null | undefined
  readonly remote: boolean
  readonly now: number
}): ReadonlyArray<RowCardLine> => {
  const lines: Array<RowCardLine> = []
  if (input.machine !== '') lines.push({ label: 'Machine', value: input.offline ? `${input.machine} · offline` : input.machine })
  if (input.facts !== undefined && input.facts.model !== '') lines.push({ label: 'Model', value: input.facts.model })
  if (input.facts !== undefined && input.facts.account !== '') lines.push({ label: 'Account', value: input.facts.account })
  const turn = turnLine({
    state: input.facts?.state ?? 'idle',
    startedAt: input.facts?.startedAt ?? null,
    endedAt: input.facts?.endedAt ?? null,
    now: input.now,
  })
  if (turn !== '') lines.push({ label: 'Turn', value: turn })
  lines.push(...usageLines({ usage: input.usage, remote: input.remote, machine: input.machine }))
  lines.push({
    label: 'Project',
    value: ThreadRow.projectLabel(input.thread.project),
    ...(input.thread.project === null ? {} : { tip: input.thread.project }),
  })
  return lines
}
