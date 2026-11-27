import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

const BudgetStatus = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  metric: Schema.Literals(['costMicros', 'tokens', 'calls', 'wallMillis', 'quotaPercent']),
  window: Schema.String,
  subject: Schema.NullOr(Schema.String),
  spent: Schema.Int,
  limit: Schema.Int,
  remaining: Schema.Int,
  percent: Schema.Int,
  state: Schema.Literals(['ok', 'alert', 'exhausted']),
  held: Schema.Array(Schema.Struct({ runId: Schema.String, mode: Schema.Literals(['paused', 'refused']), reason: Schema.String, at: Schema.Int })),
  overrides: Schema.Int,
})

const ResumeOutput = Schema.Struct({
  resumed: Schema.Array(Schema.String),
  released: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.Struct({ runId: Schema.String, error: Schema.String })),
})

const RowKey = Schema.Struct({ id: Schema.String, subject: Schema.NullOr(Schema.String) })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

const tokens = (count: number) => (count < 1_000 ? String(count) : `${(count / 1_000).toFixed(1)}k`)

/** A limit in its metric's unit: dollars for cost, a compact count otherwise (the unit is named once per row). */
const amounts = {
  costMicros: value => `$${(value / 1_000_000).toFixed(4)}`,
  tokens,
  calls: value => String(value),
  wallMillis: value => `${Math.round(value / 1_000)}s`,
  quotaPercent: value => `${value}%`,
} satisfies Record<Schema.Schema.Type<typeof BudgetStatus>['metric'], (value: number) => string>

/** The unit's name after the pair of numbers, empty where the amount already carries it. */
const units = {
  costMicros: '',
  tokens: ' tokens',
  calls: ' calls',
  wallMillis: '',
  quotaPercent: '',
} satisfies Record<Schema.Schema.Type<typeof BudgetStatus>['metric'], string>

/** Spent against the limit, how much of it that is, and what is left: the two numbers a budget is read for. */
const rowOf = (status: Schema.Schema.Type<typeof BudgetStatus>, amount: (value: number) => string): ScreenRow => ({
  key: status.id,
  label: `${status.state === 'exhausted' ? '✗' : status.state === 'alert' ? '!' : '●'} ${status.id}${status.subject === null ? '' : ` · ${status.subject}`}`,
  detail: [
    `${amount(status.spent)} / ${amount(status.limit)}${units[status.metric]}`,
    `${status.percent}%`,
    `${amount(status.remaining)} left`,
    ...(status.held.length === 0 ? [] : [`${status.held.length} held`]),
    ...(status.overrides === 0 ? [] : [`${status.overrides} override`]),
  ].join(' · '),
  section: status.state,
  data: { id: status.id, subject: status.subject },
})

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(BudgetStatus), output).map(status => rowOf(status, amounts[status.metric]))

/** What resuming did, or the next step when the budget held nothing. */
const resumeText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(ResumeOutput, output)
  if (result.resumed.length + result.released.length + result.failed.length === 0)
    return 'no runs were held by this budget: raise its limit with `mao budgets set`, or let one call through with `mao budgets override`.'
  return [
    `${result.resumed.length} resumed · ${result.released.length} released · ${result.failed.length} failed`,
    ...result.resumed.map(runId => `resumed ${runId}`),
    ...result.released.map(runId => `released ${runId}`),
    ...result.failed.map(failure => `failed ${failure.runId}: ${failure.error}`),
  ].join('\n')
}

/** Every budget with its spend and what is left, fullest first: `u` resumes the runs one held. */
const budgetsScreen: ScreenSpec = {
  id: 'budgets',
  title: 'Budgets',
  slash: 'budgets',
  load: { operation: 'budgets.status', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'u',
      label: 'Resume',
      operation: 'budgets.resume',
      input: row => {
        const key = keyOf(row)
        return key.subject === null ? { id: key.id } : { id: key.id, subject: key.subject }
      },
      confirm: false,
      after: 'result',
      format: resumeText,
    },
  ],
}

/** The `./tui/budgets` module `maocode.tui` declares: the TUI loads it the first time `/budgets` opens. */
export default budgetsScreen
