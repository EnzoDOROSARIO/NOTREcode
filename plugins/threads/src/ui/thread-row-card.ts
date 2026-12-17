import { TextKit } from '@notrecode/runtime-contracts/text'
import { Schema } from 'effect'
import type { Thread } from '../contracts.ts'
import type { ThreadFacts } from '../facts-contracts.ts'
import { ThreadRow } from './thread-list-helpers.ts'

/**
 * What a thread list row's hover card shows, as plain lines (owner 2026-12-17: the label column read as a form; denser,
 * as Linear's and t3code's previews are): each line leads with a glyph instead of a label. The turn's state and when it
 * last did something come first, then what still runs under it, the model and account, the usage with its cache share,
 * and where it lives. Pure, so the preview card stays a thin view and every wording is testable without a browser.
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

/** The glyph a line leads with: a page mask, or the model maker's mark. */
type RowCardGlyph = 'activity' | 'bot' | 'maker' | 'chart' | 'gauge' | 'folder'

interface RowCardLine {
  /** Which line it is: the card's `data-row-card-line`. */
  readonly part: 'state' | 'children' | 'model' | 'usage' | 'tokens' | 'where'
  readonly glyph: RowCardGlyph
  readonly value: string
  readonly tip?: string
}

const turnLine = (input: { readonly facts: ThreadFacts | undefined; readonly updatedAt: number; readonly now: number }): string => {
  const startedAt = input.facts?.startedAt ?? null
  const endedAt = input.facts?.endedAt ?? null
  const since = startedAt === null ? [] : [TextKit.elapsed({ since: startedAt, now: input.now })]
  const doing = (words: string) => (words === '' ? [] : [words])
  const state = input.facts?.state ?? 'idle'
  if (state === 'working') return ['Running', ...doing(input.facts?.activity ?? ''), ...since].join(' · ')
  if (state === 'waiting') return ['Waiting for you', ...doing(input.facts?.waitingOn ?? ''), ...since].join(' · ')
  const took = startedAt === null || endedAt === null ? [] : [TextKit.duration({ millis: endedAt - startedAt })]
  const ago = TextKit.age({ at: endedAt ?? input.updatedAt, now: input.now, style: 'detail' })
  if (state === 'failed') return ['Failed', ...took, ago].join(' · ')
  return took.length === 0 ? `Idle · ${ago}` : ['Done', ...took, ago].join(' · ')
}

const childrenLine = (facts: ThreadFacts | undefined): ReadonlyArray<RowCardLine> => {
  if (facts === undefined || (facts.subagents === 0 && facts.jobs === 0)) return []
  const counts = [
    ...(facts.subagents === 0 ? [] : [TextKit.plural({ count: facts.subagents, one: 'subagent' })]),
    ...(facts.jobs === 0 ? [] : [`${TextKit.plural({ count: facts.jobs, one: 'job' })} running`]),
  ]
  return [{ part: 'children', glyph: 'bot', value: counts.join(' · ') }]
}

/** The model the last turn ran, its maker's prefix left to the mark, and the account it was routed to. */
const modelLine = (facts: ThreadFacts | undefined): ReadonlyArray<RowCardLine> => {
  const model = facts?.model ?? ''
  const account = facts?.account ?? ''
  const name = model.slice(model.indexOf('/') + 1)
  const ran = [...(name === '' ? [] : [name]), ...(account === '' ? [] : [account])]
  if (ran.length === 0) return []
  return [{ part: 'model', glyph: 'maker', value: ran.join(' · '), ...(model === '' ? {} : { tip: model }) }]
}

const usageLines = (input: { readonly usage: RowUsage | null | undefined; readonly remote: boolean; readonly machine: string }): ReadonlyArray<RowCardLine> => {
  if (input.remote) return [{ part: 'usage', glyph: 'chart', value: input.machine === '' ? 'Usage on another machine' : `Usage on ${input.machine}` }]
  if (input.usage === undefined) return [{ part: 'usage', glyph: 'chart', value: 'Reading usage…' }]
  if (input.usage === null) return [{ part: 'usage', glyph: 'chart', value: 'Usage unknown' }]
  const usage = input.usage
  if (usage.steps === 0 && usage.tokens === 0) return []
  const work = [
    ...(usage.turns === null ? [] : [TextKit.plural({ count: usage.turns, one: 'turn' })]),
    TextKit.plural({ count: usage.steps, one: 'step' }),
    ...(usage.costMicros > 0 ? [TextKit.dollars({ micros: usage.costMicros, cents: true })] : []),
  ]
  const tokens = [TextKit.tokens(usage.tokens), ...(usage.cacheHit === null ? [] : [`cache ${Math.round(usage.cacheHit)}%`])]
  return [
    { part: 'usage', glyph: 'chart', value: work.join(' · ') },
    { part: 'tokens', glyph: 'gauge', value: tokens.join(' · ') },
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
  const machine = input.machine === '' ? [] : [input.offline ? `${input.machine} (offline)` : input.machine]
  return [
    { part: 'state', glyph: 'activity', value: turnLine({ facts: input.facts, updatedAt: input.thread.updatedAt, now: input.now }) },
    ...childrenLine(input.facts),
    ...modelLine(input.facts),
    ...usageLines({ usage: input.usage, remote: input.remote, machine: input.machine }),
    {
      part: 'where',
      glyph: 'folder',
      value: [ThreadRow.projectLabel(input.thread.project), ...machine].join(' · '),
      ...(input.thread.project === null ? {} : { tip: input.thread.project }),
    },
  ]
}
