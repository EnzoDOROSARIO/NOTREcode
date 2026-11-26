import {
  type Budget,
  type BudgetMetric,
  type BudgetStatus,
  budgetsGet,
  budgetsList,
  budgetsOverride,
  budgetsRemove,
  budgetsResume,
  budgetsSet,
  budgetsStatus,
} from '@maocode/budgets/contracts'
import type { KernelShape } from '@maocode/kernel'
import { pluginsEnable } from '@maocode/plugin-manager/contracts'
import { runsGet } from '@maocode/runs/contracts'
import { Effect, Option, Schema } from 'effect'
import { type Caller, withCaller } from '../caller.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { type CliEnvironment, withCliRuntime, withCoreRuntime } from '../runtime.ts'

const amounts: Record<BudgetMetric, (value: number) => string> = {
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000_000 ? 4 : 2)}`,
  tokens: value => `${value} tokens`,
  calls: value => `${value} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
}

const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)

const statusLine = (status: BudgetStatus) =>
  [
    status.id,
    status.subject ?? 'installation',
    `${amount(status.metric, status.spent)} / ${amount(status.metric, status.limit)}`,
    `${status.percent}%`,
    status.state,
    status.forecast === null ? '' : `forecast ${amount(status.metric, status.forecast)}`,
    status.held.length === 0 ? '' : `held ${status.held.map(held => `${held.runId} (${held.mode})`).join(', ')}`,
    status.overrides === 0 ? '' : `${status.overrides} override${status.overrides === 1 ? '' : 's'} left`,
  ]
    .filter(cell => cell !== '')
    .join('\t')

const definitionLine = (budget: Budget, source: string) =>
  [
    budget.id,
    budget.enabled === false ? 'off' : 'on',
    `${budget.scope}${budget.subject === undefined ? '' : `:${budget.subject}`}`,
    `${budget.metric}${budget.account === undefined ? '' : `@${budget.account}`}`,
    budget.window === 'rolling' ? `rolling ${budget.rollingMinutes}m` : budget.window,
    amount(budget.metric, budget.limit),
    `alert ${budget.alertPercent ?? 80}% pause ${budget.pausePercent ?? 100}% ${budget.onExceed ?? 'deny'}`,
    source,
  ].join('\t')

/** This process's kernel behind a `Caller`, so a budgets command reads the same whichever side `--remote` picked. */
const localCaller = (kernel: KernelShape): Caller => ({
  invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.mapError(cliErrors.renderError)),
  invokeEncoded: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.mapError(cliErrors.renderWireError)),
})

/**
 * The reads: the core profile here, one `POST /invoke` per call on the server. Budgets is a runtime built-in, so the core
 * profile serves it; the budget definitions themselves may be config or stored, which is the kernel's business.
 */
const onBudgetsRead = <A>(target: RemoteTarget, use: (caller: Caller) => Effect.Effect<A, CliFailure, CliEnvironment>) =>
  target._tag === 'Remote' ? withCaller(target, { capabilities: [] }, use) : withCoreRuntime(({ kernel }) => use(localCaller(kernel)))

/**
 * The writes: the full profile, so a plugin that decorates `budgets.remove`/`budgets.override` or replaces `runs.get`
 * serves the command exactly as it serves the server (the resumed runs are read back here, or there).
 */
const onBudgetsWrite = <A>(target: RemoteTarget, use: (caller: Caller) => Effect.Effect<A, CliFailure, CliEnvironment>) =>
  target._tag === 'Remote' ? withCaller(target, {}, use) : withCliRuntime(({ kernel }) => use(localCaller(kernel)))

/**
 * Budgets are on once one is defined: say how to define one instead of a resolution error. The probe reads the list, so it
 * answers the same on a server that does not serve budgets (`--remote` makes the call there).
 */
const requireBudgets = (caller: Caller) =>
  caller.invoke(budgetsList, {}).pipe(
    Effect.asVoid,
    Effect.catchIf(
      error => error.code === 'not_found',
      () =>
        cliErrors.failure(
          'no budget is defined, so the budgets plugin is off',
          'Create one with `mao budgets set <id> --scope installation --metric costMicros --window day --limit 5000000`; that turns budgets on.',
          'operation_failed',
        ),
    ),
  )

/** The state each resumed run reached, and why the others could not resume. */
const resumedLines = (
  caller: Caller,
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

const status = (options: { readonly id: string | undefined; readonly thread: string | undefined }, target: RemoteTarget) =>
  onBudgetsRead(target, caller =>
    Effect.gen(function* () {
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
          : Effect.forEach(statuses, entry => out.line(statusLine(entry)), { discard: true }),
      )
    }),
  )

const list = (target: RemoteTarget) =>
  onBudgetsRead(target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* requireBudgets(caller)
      const entries = yield* caller.invoke(budgetsList, {})
      yield* render(
        entries,
        entries.length === 0
          ? out.line('no budgets; create one with `mao budgets set <id> --scope … --metric … --window … --limit …`.')
          : Effect.forEach(entries, entry => out.line(definitionLine(entry.budget, entry.source)), { discard: true }),
      )
    }),
  )

const show = (id: string, target: RemoteTarget) =>
  onBudgetsRead(target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* requireBudgets(caller)
      const view = yield* caller.invoke(budgetsGet, { id })
      yield* render(
        view,
        Effect.gen(function* () {
          yield* out.line(definitionLine(view.entry.budget, view.entry.source))
          yield* Effect.forEach(view.statuses, entry => out.line(statusLine(entry)), { discard: true })
        }),
      )
    }),
  )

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
const ensureBudgets = (kernel: KernelShape) =>
  Effect.gen(function* () {
    if (Option.isSome(yield* Effect.option(kernel.operation(budgetsList.id)))) return false
    yield* kernel.invoke(pluginsEnable, { id: 'budgets' }).pipe(Effect.mapError(cliErrors.renderError))
    return true
  })

/** Flags over the current definition: `mao budgets set daily --limit 9000` raises an existing budget and keeps the rest. */
const set = (flags: SetFlags) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const enabled = yield* ensureBudgets(kernel)
      const current = Option.map(yield* Effect.option(kernel.invoke(budgetsGet, { id: flags.id })), view => view.entry.budget)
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
      // Validated by budgets.set's input Schema at the kernel boundary, which names the field and the fix.
      const budget = { ...Option.getOrElse(current, () => ({})), ...given, id: flags.id }
      const result = yield* kernel.invokeEncoded(budgetsSet.id, { budget, resume: flags.resume, wait: true }).pipe(Effect.mapError(cliErrors.renderError))
      const decoded = yield* Schema.decodeUnknownEffect(budgetsSet.output)(result).pipe(
        Effect.mapError(() => cliErrors.failure('budgets.set answered with an unexpected shape', 'Check `mao ops describe budgets.set`.', 'operation_failed')),
      )
      yield* render(
        decoded,
        Effect.gen(function* () {
          if (enabled) yield* out.line('enabled budgets')
          yield* out.line(`${decoded.previous === null ? 'created' : 'updated'}\t${definitionLine(decoded.entry.budget, decoded.entry.source)}`)
          yield* Effect.forEach(yield* resumedLines(localCaller(kernel), decoded), line => out.line(line), { discard: true })
        }),
      )
    }),
  )

const remove = (options: { readonly id: string; readonly confirm: boolean }, target: RemoteTarget) =>
  onBudgetsWrite(target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* requireBudgets(caller)
      if (!options.confirm)
        return yield* cliErrors.failure(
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
    }),
  )

const grantedLine = (id: string, granted: { readonly scope: 'call' | 'run'; readonly granted: number; readonly runs: ReadonlyArray<string> }) =>
  granted.scope === 'call'
    ? `allowed ${granted.granted} more call${granted.granted === 1 ? '' : 's'} through ${id}`
    : `allowed every call of run ${granted.runs.join(', ')} through ${id}`

const override = (
  options: {
    readonly id: string
    readonly scope: 'call' | 'run' | undefined
    readonly subject: string | undefined
    readonly calls: number | undefined
    readonly runId: string | undefined
  },
  target: RemoteTarget,
) =>
  onBudgetsWrite(target, caller =>
    Effect.gen(function* () {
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
    }),
  )

const resume = (options: { readonly id: string; readonly subject: string | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      yield* requireBudgets(localCaller(kernel))
      const result = yield* kernel
        .invoke(budgetsResume, { id: options.id, ...(options.subject === undefined ? {} : { subject: options.subject }), wait: true })
        .pipe(Effect.mapError(cliErrors.renderError))
      const lines = [
        ...(yield* resumedLines(localCaller(kernel), result)),
        ...(result.released.length === 0 ? [] : [`released\t${result.released.join(', ')} (no longer paused or failed)`]),
      ]
      yield* render(
        result,
        Effect.forEach(lines.length === 0 ? [`budget ${options.id} holds no run`] : lines, line => out.line(line), { discard: true }),
      )
    }),
  )

/** The budgets commands, grouped so the module has one export. */
export const budgets = { status, list, show, set, remove, override, resume }
