import {
  type Budget,
  BudgetMetric,
  BudgetScope,
  BudgetWindow,
  type BudgetStatus,
  budgetMetrics,
  budgetScopes,
  budgetWindows,
  budgetsGet,
  type HeldRun,
  budgetsList,
  budgetsOverride,
  budgetsRemove,
  budgetsResume,
  budgetsSet,
  budgetsStatus,
} from '../contracts.ts'
import { runsGet } from '@maocode/runs/contracts'
import { Effect, Option, Schema } from 'effect'
import { Caller, type CallerShape, Output, defineCliCommand, failure, render } from '@maocode/cli-plugin'

const amounts: Record<BudgetMetric, (value: number) => string> = {
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000_000 ? 4 : 2)}`,
  tokens: value => `${value} tokens`,
  calls: value => `${value} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
}

const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)

/**
 * A table: every column as wide as its widest cell, the numbers right-aligned so a magnitude compares by eye, the words
 * left so they read as words. A column no row fills is dropped with its header name, so an empty forecast says none
 * without naming a value that is not there, and padding is measured over the rows printed.
 */
const aligned = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>, right: ReadonlySet<number>) => {
  const columns = Math.max(header.length, ...rows.map(cells => cells.length))
  const fill = (cells: ReadonlyArray<string>) => [...cells, ...Array<string>(columns - cells.length).fill('')]
  const grid = rows.map(fill)
  const kept = Array.from({ length: columns }, (_, column) => column).filter(column => column === 0 || grid.some(cells => (cells[column] ?? '') !== ''))
  const all = [fill(header), ...grid].map(cells => kept.map(column => cells[column] ?? ''))
  const widths = kept.map((_, index) => Math.max(...all.map(cells => (cells[index] ?? '').length)))
  return all.map(cells =>
    cells
      .map((cell, index) => (right.has(kept[index] ?? -1) ? cell.padStart(widths[index] ?? 0) : cell.padEnd(widths[index] ?? 0)))
      .join('\t')
      .trimEnd(),
  )
}

/** The status table's columns, in the order `statusCells` fills them: a header, so `1 calls / 5 calls` is identified. */
const statusHeader = ['budget', 'subject', 'spent / limit', 'used', 'state', 'forecast', 'allowances']

/** One status row's cells. A total or rolling window has no end, so it has no forecast and the cell stays empty. */
const statusCells = (status: BudgetStatus) => [
  status.id,
  status.subject ?? 'installation',
  `${amount(status.metric, status.spent)} / ${amount(status.metric, status.limit)}`,
  `${status.percent}%`,
  status.state,
  status.forecast === null ? '' : `forecast ${amount(status.metric, status.forecast)}`,
  status.overrides === 0 ? '' : `${status.overrides} override${status.overrides === 1 ? '' : 's'} left`,
]

/** How a held run continues: a paused one resumes, one whose call was refused retries from the call that failed. */
const resumeHint = (held: HeldRun) => (held.mode === 'paused' ? `mao runs resume ${held.runId}` : `mao runs retry ${held.runId}`)

/**
 * Held runs are what a person has to answer for: they come before the history rows, each naming the budget and scope it
 * counts against and the one command that continues it, so nothing is left as a bare runner id in a cell.
 */
const heldLines = (statuses: ReadonlyArray<BudgetStatus>) => {
  const held = statuses.flatMap(status => status.held.map(run => ({ status, run })))
  if (held.length === 0) return []
  return [
    'needs you',
    ...held.map(({ status, run }) => [`${status.id}`, status.subject ?? 'installation', `run ${run.runId}`, run.mode, run.reason, resumeHint(run)].join('\t')),
  ]
}

/** A status block: what needs you first, then the spend each budget holds. */
const statusLines = (statuses: ReadonlyArray<BudgetStatus>) => [...heldLines(statuses), ...aligned(statusHeader, statuses.map(statusCells), new Set([2, 3]))]

const definitionCells = (budget: Budget, source: string) => [
  budget.id,
  budget.enabled === false ? 'off' : 'on',
  `${budget.scope}${budget.subject === undefined ? '' : `:${budget.subject}`}`,
  `${budget.metric}${budget.account === undefined ? '' : `@${budget.account}`}`,
  budget.window === 'rolling' ? `rolling ${budget.rollingMinutes}m` : budget.window,
  amount(budget.metric, budget.limit),
  `alert ${budget.alertPercent ?? 80}% pause ${budget.pausePercent ?? 100}% ${budget.onExceed ?? 'deny'}`,
  source,
]

/** The list's columns, in the order `definitionCells` fills them. */
const definitionHeader = ['budget', 'state', 'scope', 'metric', 'window', 'limit', 'thresholds', 'source']

const definitionLine = (budget: Budget, source: string) => definitionCells(budget, source).join('\t')

/**
 * Budgets are on once one is defined: say how to define one instead of a resolution error. The probe reads the list, so it
 * answers the same on a server that does not serve budgets (`--remote` makes the call there).
 */
const requireBudgets = (caller: CallerShape) =>
  caller.invoke(budgetsList, {}).pipe(
    Effect.asVoid,
    Effect.catchIf(
      error => error.code === 'not_found',
      () =>
        failure(
          'no budget is defined, so the budgets plugin is off',
          'Create one with `mao budgets set <id> --scope installation --metric costMicros --window day --limit 5000000`; that turns budgets on.',
          'operation_failed',
        ),
    ),
  )

/** The state each resumed run reached, and why the others could not resume. */
const resumedLines = (
  caller: CallerShape,
  outcome: { readonly resumed: ReadonlyArray<string>; readonly failed: ReadonlyArray<{ readonly runId: string; readonly error: string }> },
) =>
  Effect.map(
    Effect.forEach(outcome.resumed, runId =>
      Effect.map(
        Effect.option(caller.invoke(runsGet, { runId })),
        run => `${runId} ${Option.match(run, { onNone: () => 'unknown', onSome: found => found.state })}`,
      ),
    ),
    states => [
      ...(states.length === 0 ? [] : [`resumed\t${states.join(', ')}`]),
      ...outcome.failed.map(failure => `not resumed\t${failure.runId}: ${failure.error}`),
    ],
  )

const showStatus = (options: { readonly id: string | undefined; readonly thread: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    const statuses = yield* caller.invoke(budgetsStatus, {
      ...(options.id === undefined ? {} : { id: options.id }),
      ...(options.thread === undefined ? {} : { thread: options.thread }),
    })
    yield* render(
      statuses,
      statuses.length === 0
        ? out.line('no budget has spend to report; create one with `mao budgets set <id> --scope thread --metric costMicros --window day --limit 5000000`.')
        : Effect.forEach(statusLines(statuses), line => out.line(line), { discard: true }),
    )
  })

const listDefinitions = () =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    const entries = yield* caller.invoke(budgetsList, {})
    yield* render(
      entries,
      entries.length === 0
        ? out.line('no budgets; create one with `mao budgets set <id> --scope … --metric … --window … --limit …`.')
        : Effect.forEach(
            aligned(
              definitionHeader,
              entries.map(entry => definitionCells(entry.budget, entry.source)),
              new Set([5]),
            ),
            line => out.line(line),
            { discard: true },
          ),
    )
  })

const showDefinition = (id: string) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    const view = yield* caller.invoke(budgetsGet, { id })
    yield* render(
      view,
      Effect.gen(function* () {
        yield* out.line(definitionLine(view.entry.budget, view.entry.source))
        yield* Effect.forEach(statusLines(view.statuses), line => out.line(line), { discard: true })
      }),
    )
  })

interface SetFlags {
  readonly id: string
  readonly scope: string | undefined
  readonly subject: string | undefined
  readonly metric: string | undefined
  readonly window: string | undefined
  readonly rollingMinutes: number | undefined
  readonly limit: number | undefined
  readonly alertPercent: number | undefined
  readonly pausePercent: number | undefined
  readonly onExceed: string | undefined
  readonly account: string | undefined
  readonly quotaWindow: string | undefined
  readonly notify: string | undefined
  readonly enabled: boolean | undefined
  readonly resume: boolean
}

/** Creating a budget is the opt-in: `mao budgets set` turns the built-in on first, live, instead of asking for a separate step. */
const ensureBudgets = (caller: CallerShape) =>
  Effect.gen(function* () {
    const listed = yield* Effect.result(caller.invoke(budgetsList, {}))
    if (listed._tag === 'Success') return false
    // With no budget defined the built-in is off, so `budgets.list` is not served at all; any other failure is real.
    if (listed.failure.code !== 'not_found') return yield* Effect.fail(listed.failure)
    yield* caller.invokeEncoded('plugins.enable', { id: 'budgets' })
    return true
  })

/**
 * The flags over the current definition, decoded by `budgets.set`'s own input Schema: a call that runs here and one that
 * runs on the server refuse the same value with the same message.
 */
const setInput = (input: { readonly budget: unknown; readonly resume: boolean }) =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(budgetsSet.input))({ ...input, wait: true }).pipe(
    Effect.mapError(error =>
      failure(
        `invalid input for ${budgetsSet.id}: ${error.message}`,
        'Run `mao budgets set --help` for the flags it takes; `mao ops describe budgets.set` prints the exact input.',
        'invalid_value',
      ),
    ),
  )

/** Flags over the current definition: `mao budgets set daily --limit 9000` raises an existing budget and keeps the rest. */
const save = (flags: SetFlags) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const enabled = yield* ensureBudgets(caller)
    const current = Option.map(yield* Effect.option(caller.invoke(budgetsGet, { id: flags.id })), view => view.entry.budget)
    const given = Object.fromEntries(
      Object.entries({
        scope: flags.scope,
        subject: flags.subject,
        metric: flags.metric,
        window: flags.window,
        rollingMinutes: flags.rollingMinutes,
        limit: flags.limit,
        alertPercent: flags.alertPercent,
        pausePercent: flags.pausePercent,
        onExceed: flags.onExceed,
        account: flags.account,
        quotaWindow: flags.quotaWindow,
        notify: flags.notify,
        enabled: flags.enabled,
      }).filter(([, value]) => value !== undefined),
    )
    const budget = { ...Option.getOrElse(current, () => ({})), ...given, id: flags.id }
    const decoded = yield* caller.invoke(budgetsSet, yield* setInput({ budget, resume: flags.resume }))
    yield* render(
      decoded,
      Effect.gen(function* () {
        if (enabled) yield* out.line('enabled budgets')
        yield* out.line(`${decoded.previous === null ? 'created' : 'updated'}\t${definitionLine(decoded.entry.budget, decoded.entry.source)}`)
        yield* Effect.forEach(yield* resumedLines(caller, decoded), line => out.line(line), { discard: true })
      }),
    )
  })

const removeDefinition = (options: { readonly id: string; readonly confirm: boolean }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    if (!options.confirm)
      return yield* failure(
        `removing budget ${options.id} needs --confirm`,
        `Run \`mao budgets remove ${options.id} --confirm\`; its spend history stays.`,
        'missing_required',
      )
    // Waits: a one-shot `mao` that forked the resumes would exit before they ran.
    const removed = yield* caller.invoke(budgetsRemove, { id: options.id, confirm: true, wait: true })
    const lines = [`removed\t${removed.removed.budget.id}`, ...(yield* resumedLines(caller, removed))]
    yield* render(
      removed,
      Effect.forEach(lines, line => out.line(line), { discard: true }),
    )
  })

const grantedLine = (id: string, granted: { readonly scope: 'call' | 'run'; readonly granted: number; readonly runs: ReadonlyArray<string> }) =>
  granted.scope === 'call'
    ? `allowed ${granted.granted} more call${granted.granted === 1 ? '' : 's'} through ${id}`
    : `allowed every call of run ${granted.runs.join(', ')} through ${id}`

const grantOverride = (options: {
  readonly id: string
  readonly scope: 'call' | 'run' | undefined
  readonly subject: string | undefined
  readonly calls: number | undefined
  readonly runId: string | undefined
}) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    const granted = yield* caller.invoke(budgetsOverride, {
      id: options.id,
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.subject === undefined ? {} : { subject: options.subject }),
      ...(options.calls === undefined ? {} : { calls: options.calls }),
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      wait: true,
    })
    const lines = yield* resumedLines(caller, granted)
    yield* render(
      granted,
      Effect.forEach([grantedLine(options.id, granted), ...lines], line => out.line(line), {
        discard: true,
      }),
    )
  })

const resumeRuns = (options: { readonly id: string; readonly subject: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* requireBudgets(caller)
    const result = yield* caller.invoke(budgetsResume, {
      id: options.id,
      ...(options.subject === undefined ? {} : { subject: options.subject }),
      wait: true,
    })
    const lines = [
      ...(yield* resumedLines(caller, result)),
      ...(result.released.length === 0 ? [] : [`released\t${result.released.join(', ')} (no longer paused or failed)`]),
    ]
    yield* render(
      result,
      Effect.forEach(lines.length === 0 ? [`budget ${options.id} holds no run`] : lines, line => out.line(line), { discard: true }),
    )
  })

const noFields = Schema.Struct({})
const budgetId = Schema.Struct({ id: Schema.String.annotate({ description: 'Budget id (`mao budgets list`).' }) })
/** The flag help lists the contract's literals, so `--help` and the operation schema never disagree. */
const choices = (values: ReadonlyArray<string>) => values.join(' | ')
const subject = Schema.optionalKey(
  Schema.String.annotate({
    description: 'The project, thread, agent, participant, trigger or root run id; omitted: the budget applies to each one on its own.',
  }),
)
const text = (description: string) => Schema.optionalKey(Schema.String.annotate({ description }))
const integer = (description: string) => Schema.optionalKey(Schema.Int.annotate({ description }))
const toggle = (description: string) => Schema.optionalKey(Schema.Boolean.annotate({ description }))

export const status = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({ id: text('Only this budget.'), thread: text('Only the budgets a call on this thread counts against.') }),
  run: ({ flags }) => showStatus({ id: flags.id, thread: flags.thread }),
})

export const list = defineCliCommand({ args: noFields, flags: noFields, run: listDefinitions })
export const show = defineCliCommand({ args: budgetId, flags: noFields, run: ({ args }) => showDefinition(args.id) })

export const set = defineCliCommand({
  args: budgetId,
  flags: Schema.Struct({
    scope: Schema.optionalKey(BudgetScope.annotate({ description: `${choices(budgetScopes)}.` })),
    subject,
    metric: Schema.optionalKey(BudgetMetric.annotate({ description: `${choices(budgetMetrics)}.` })),
    window: Schema.optionalKey(BudgetWindow.annotate({ description: `${choices(budgetWindows)} (calendar windows are UTC).` })),
    rollingMinutes: integer('Length of a rolling window.'),
    limit: integer('In the metric unit: micro-dollars, tokens, calls, milliseconds or percent.'),
    alert: integer('Percent of the limit that sends one inbox alert per window (default 80).'),
    pause: integer('Percent of the limit that pauses running runs in scope (default 100).'),
    onExceed: Schema.optionalKey(
      Schema.Literals(['deny', 'ask']).annotate({ description: 'A call over the limit is refused (deny, default) or held for approval (ask).' }),
    ),
    account: text('quotaPercent: the ai-accounts account whose quota counts.'),
    quotaWindow: text('quotaPercent: a window id (five_hour) or kind (session, weekly).'),
    notify: text('Who gets alerts (default: the person behind the call).'),
    disable: toggle('Keep the budget but stop enforcing it.'),
    enable: toggle('Enforce a disabled budget again.'),
    noResume: toggle('Do not resume the runs the budget held.'),
  }),
  run: ({ args, flags }) =>
    save({
      id: args.id,
      scope: flags.scope,
      subject: flags.subject,
      metric: flags.metric,
      window: flags.window,
      rollingMinutes: flags.rollingMinutes,
      limit: flags.limit,
      alertPercent: flags.alert,
      pausePercent: flags.pause,
      onExceed: flags.onExceed,
      account: flags.account,
      quotaWindow: flags.quotaWindow,
      notify: flags.notify,
      enabled: flags.disable ? false : flags.enable ? true : undefined,
      resume: !flags.noResume,
    }),
})

export const remove = defineCliCommand({
  args: budgetId,
  flags: Schema.Struct({ confirm: toggle('Required: the definition is deleted.') }),
  run: ({ args, flags }) => removeDefinition({ id: args.id, confirm: flags.confirm ?? false }),
})

export const override = defineCliCommand({
  args: budgetId,
  flags: Schema.Struct({
    subject,
    scope: Schema.optionalKey(
      Schema.Literals(['call', 'run']).annotate({
        description: 'call (default): let --calls calls through; run: let every call of a run tree through until it ends.',
      }),
    ),
    calls: integer('How many refused calls to let through (default 1).'),
    run: text('--scope run: the run whose tree goes through; omitted: each run the budget holds.'),
  }),
  run: ({ args, flags }) => grantOverride({ id: args.id, scope: flags.scope, subject: flags.subject, calls: flags.calls, runId: flags.run }),
})

export const resume = defineCliCommand({
  args: budgetId,
  flags: Schema.Struct({ subject }),
  run: ({ args, flags }) => resumeRuns({ id: args.id, subject: flags.subject }),
})
