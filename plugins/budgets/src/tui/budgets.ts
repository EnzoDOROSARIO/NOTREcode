import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'

const BudgetStatus = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  metric: Schema.Literals(['costMicros', 'tokens', 'calls', 'wallMillis', 'quotaPercent', 'quotaShare']),
  window: Schema.String,
  subject: Schema.NullOr(Schema.String),
  spent: Schema.Int,
  limit: Schema.Int,
  remaining: Schema.Int,
  percent: Schema.Int,
  state: Schema.Literals(['ok', 'alert', 'exhausted', 'unknown']),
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
  quotaShare: value => `${value}%`,
} satisfies Record<Schema.Schema.Type<typeof BudgetStatus>['metric'], (value: number) => string>

/** The unit's name after the pair of numbers, empty where the amount already carries it. */
const units = {
  costMicros: '',
  tokens: ' tokens',
  calls: ' calls',
  wallMillis: '',
  quotaPercent: '',
  quotaShare: '',
} satisfies Record<Schema.Schema.Type<typeof BudgetStatus>['metric'], string>

/** The glyph a row leads with: the state as one mark, never instead of the word the details repeat. */
const glyphs = { ok: '●', alert: '!', exhausted: '✗', unknown: '?' } as const

/** Spent against the limit, how much of it that is, and what is left: the two numbers a budget is read for. */
const rowOf = (status: Schema.Schema.Type<typeof BudgetStatus>, amount: (value: number) => string): ScreenRow => ({
  key: status.id,
  label: `${glyphs[status.state]} ${status.id}${status.subject === null ? '' : ` · ${status.subject}`}`,
  detail:
    status.state === 'unknown'
      ? `${amount(status.limit)}${units[status.metric]} limit · usage unknown`
      : [
          `${amount(status.spent)} / ${amount(status.limit)}${units[status.metric]}`,
          `${status.percent}%`,
          `${amount(status.remaining)} left`,
          ...(status.held.length === 0 ? [] : [`${status.held.length} held`]),
          ...(status.overrides === 0 ? [] : [`${status.overrides} override`]),
        ].join(' · '),
  section: status.state,
  data: { id: status.id, subject: status.subject, runId: null },
})

/**
 * The runs one budget holds, as rows under it (`plans/work/ui-parity.md` T2.1): each names the run, how the budget stopped it,
 * and the budget and spend again, because resuming one spends — the row a person is about to resume has to say what it
 * costs without them reading back up the list.
 */
const heldRows = (status: Schema.Schema.Type<typeof BudgetStatus>, amount: (value: number) => string): ReadonlyArray<ScreenRow> =>
  status.held.map(held => ({
    key: `${status.id}#${held.runId}`,
    label: `  ↻ ${held.runId.slice(0, 8)}`,
    detail: `${status.id} · ${amount(status.spent)} / ${amount(status.limit)}${units[status.metric]} · ${status.percent}% · ${held.mode}`,
    section: status.state,
    // The same budget input as the row above: `budgets.resume` resumes every run the budget holds.
    data: { id: status.id, subject: status.subject },
  }))

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(BudgetStatus), output).flatMap(status => [rowOf(status, amounts[status.metric]), ...heldRows(status, amounts[status.metric])])

/** What resuming did, or the next step when the budget held nothing. */
const resumeText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(ResumeOutput, output)
  if (result.resumed.length + result.released.length + result.failed.length === 0)
    return 'no runs were held by this budget: raise its limit with `notre budgets set`, or let one call through with `notre budgets override`.'
  return [
    `${result.resumed.length} resumed · ${result.released.length} released · ${result.failed.length} failed`,
    ...result.resumed.map(runId => `resumed ${runId}`),
    ...result.released.map(runId => `released ${runId}`),
    ...result.failed.map(failure => `failed ${failure.runId}: ${failure.error}`),
  ].join('\n')
}

/** The budget a row belongs to: a held run's row acts on the budget that holds it, the same operation the web calls. */
const budgetOf = (row: ScreenRow) => {
  const key = keyOf(row)
  return key.subject === null ? { id: key.id } : { id: key.id, subject: key.subject }
}

/** Every budget with its spend and what is left, fullest first, and the runs it holds under it: `r` resumes them. */
const budgetsScreen: ScreenSpec = {
  id: 'budgets',
  title: 'Budgets',
  slash: 'budgets',
  load: { operation: 'budgets.status', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'r',
      label: 'Resume held',
      operation: 'budgets.resume',
      input: budgetOf,
      // Resuming spends: the first press arms the key with the budget and its spend on screen, the second runs it.
      confirm: true,
      after: 'result',
      format: resumeText,
    },
    {
      key: 'u',
      label: 'Resume',
      operation: 'budgets.resume',
      input: budgetOf,
      // One press, and still the person's: resuming spends, and the server refuses `budgets.resume` to anyone but a
      // human, so a key that runs on the person's connection must not be one an agent can press in their place.
      confirm: false,
      human: true,
      after: 'result',
      format: resumeText,
    },
  ],
}

/** The `./tui/budgets` module `notrecode.tui` declares: the TUI loads it the first time `/budgets` opens. */
export default budgetsScreen
