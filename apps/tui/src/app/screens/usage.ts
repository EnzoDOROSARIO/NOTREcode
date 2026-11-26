import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const UsageGroup = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  calls: Schema.Int,
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  cachedTokens: Schema.Int,
  costMicros: Schema.Int,
  estimatedCalls: Schema.Int,
})

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`
const tokens = (count: number) => (count < 1_000 ? String(count) : `${(count / 1_000).toFixed(1)}k`)

/** Cache reads as a share of the whole prompt, capped at 100: a CLI can report cached tokens outside the prompt. */
const hitPercent = (group: Schema.Schema.Type<typeof UsageGroup>) => {
  const prompt = Math.max(group.inputTokens, group.cachedTokens)
  return prompt === 0 ? 0 : Math.min(100, Math.round((group.cachedTokens / prompt) * 100))
}

/** One screen row's right column: it has about 47 columns at 80 wide, so the cache hit stays in the result view. */
const summary = (group: Schema.Schema.Type<typeof UsageGroup>) =>
  `${group.calls} ${group.calls === 1 ? 'call' : 'calls'} · ${tokens(group.inputTokens)} in · ${tokens(group.outputTokens)} out · ${dollars(group.costMicros)}${group.estimatedCalls === 0 ? '' : ' · est.'}`

/** The same numbers in the wide result view, where the cache hit reads as a share of the prompt. */
const detailed = (group: Schema.Schema.Type<typeof UsageGroup>) =>
  `${group.calls} ${group.calls === 1 ? 'call' : 'calls'} · ${tokens(group.inputTokens)} in · ${tokens(group.outputTokens)} out · ${hitPercent(group)}% cached · ${dollars(group.costMicros)}${group.estimatedCalls === 0 ? '' : ` · ${group.estimatedCalls} estimated`}`

const nameOf = (key: string | null, dimension: string) => key ?? `(no ${dimension})`

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Struct({ groups: Schema.Array(UsageGroup) }), output).groups.map(group => ({
    key: group.key ?? '',
    label: nameOf(group.key, 'model'),
    detail: summary(group),
    data: {},
  }))

/** The same report grouped by the other dimension, so one screen answers "which thread cost the most". */
const byThreadText = (output: Schema.Json): string => {
  const groups = ScreenSpecs.decode(Schema.Struct({ groups: Schema.Array(UsageGroup) }), output).groups
  if (groups.length === 0) return 'no usage recorded yet: a model call records it (usage.record), or run a turn.'
  const calls = groups.reduce((total, group) => total + group.calls, 0)
  const cost = groups.reduce((total, group) => total + group.costMicros, 0)
  return [
    `by thread · ${groups.length} threads · ${calls} calls · ${dollars(cost)}`,
    ...groups.map(group => `${nameOf(group.key, 'thread')} · ${detailed(group)}`),
  ].join('\n')
}

/** Tokens and cost already recorded, by model: `t` reads the same report by thread. */
export const usageScreen: ScreenSpec = {
  id: 'usage',
  title: 'Usage',
  slash: 'usage',
  load: { operation: 'usage.report', input: () => ({ groupBy: 'model' }) },
  rows,
  actions: [
    {
      key: 't',
      label: 'By thread',
      operation: 'usage.report',
      input: () => ({ groupBy: 'thread' }),
      confirm: false,
      after: 'result',
      format: byThreadText,
    },
  ],
}
