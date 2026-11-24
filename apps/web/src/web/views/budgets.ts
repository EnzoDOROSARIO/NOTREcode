import {
  BudgetEntry,
  BudgetMetric,
  BudgetScope,
  BudgetStatus,
  BudgetWindow,
  budgetsList,
  budgetsRemove,
  budgetsResume,
  budgetsSet,
  budgetsStatus,
} from '@maocode/budgets/contracts'
import { configSet } from '@maocode/config/contracts'
import { runsWatch } from '@maocode/runs'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Draft = Schema.Struct({ id: Schema.String, scope: BudgetScope, metric: BudgetMetric, window: BudgetWindow, limit: Schema.String })
type Draft = typeof Draft.Type
const DraftField = Schema.Literals(['id', 'scope', 'metric', 'window', 'limit'])

const Model = Schema.Struct({
  /** `off` while the budgets plugin is not loaded: the panel offers to turn it on. */
  available: Schema.Literals(['loading', 'off', 'on']),
  entries: Schema.Array(BudgetEntry),
  statuses: Schema.Array(BudgetStatus),
  draft: Draft,
  busy: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Refresh: {},
  Loaded: { entries: Schema.Array(BudgetEntry), statuses: Schema.Array(BudgetStatus) },
  Off: {},
  Failed: { message: Schema.String },
  TurnedOn: {},
  Drafted: { field: DraftField, value: Schema.String },
  Saved: {},
  Removed: { id: Schema.String },
  Resumed: { id: Schema.String },
})
type Message = typeof Message.Type

const load = KernelClient.use(client =>
  Effect.gen(function* () {
    const entries = yield* client.invoke(budgetsList, {})
    const statuses = yield* client.invoke(budgetsStatus, {})
    return Message.Loaded({ entries, statuses })
  }),
).pipe(Effect.catch(() => Effect.succeed(Message.Off())))

const Load = Command.define('LoadBudgets', { messages: [Message.Loaded, Message.Off], execute: load })

const writeThenLoad = <A, E>(write: Effect.Effect<A, E, KernelClient>) =>
  write.pipe(
    Effect.andThen(load),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  )

const TurnOn = Command.define('TurnOnBudgets', {
  messages: [Message.Loaded, Message.Off, Message.Failed],
  execute: writeThenLoad(KernelClient.use(client => client.invoke(configSet, { key: 'budgets.enabled', value: true }))),
})

const Save = Command.define('SaveBudget', {
  args: { draft: Draft },
  messages: [Message.Loaded, Message.Off, Message.Failed],
  execute: ({ draft }: { readonly draft: Draft }) =>
    writeThenLoad(
      KernelClient.use(client =>
        client.invoke(budgetsSet, {
          budget: { id: draft.id.trim(), scope: draft.scope, metric: draft.metric, window: draft.window, limit: Number(draft.limit) },
        }),
      ),
    ),
})

const Remove = Command.define('RemoveBudget', {
  args: { id: Schema.String },
  messages: [Message.Loaded, Message.Off, Message.Failed],
  execute: ({ id }: { readonly id: string }) => writeThenLoad(KernelClient.use(client => client.invoke(budgetsRemove, { id, confirm: true }))),
})

const Resume = Command.define('ResumeBudget', {
  args: { id: Schema.String },
  messages: [Message.Loaded, Message.Off, Message.Failed],
  execute: ({ id }: { readonly id: string }) => writeThenLoad(KernelClient.use(client => client.invoke(budgetsResume, { id }))),
})

const draftInitial: Draft = { id: '', scope: 'thread', metric: 'costMicros', window: 'day', limit: '' }

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Refresh: () => ({ model, commands: [Load()] }),
    Loaded: ({ entries, statuses }) => ({ model: { ...model, available: 'on', entries, statuses, busy: false, error: '' } }),
    Off: () => ({ model: { ...model, available: 'off', busy: false } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
    TurnedOn: () => (model.busy ? { model } : { model: { ...model, busy: true, error: '' }, commands: [TurnOn()] }),
    Drafted: ({ field, value }) => ({ model: { ...model, draft: Schema.decodeUnknownSync(Draft)({ ...model.draft, [field]: value }) } }),
    Saved: () =>
      model.busy || model.draft.id.trim() === '' || model.draft.limit.trim() === ''
        ? { model: { ...model, error: model.busy ? model.error : 'Give the budget an id and a limit.' } }
        : { model: { ...model, busy: true, error: '' }, commands: [Save({ draft: model.draft })] },
    Removed: ({ id }) => (model.busy ? { model } : { model: { ...model, busy: true }, commands: [Remove({ id })] }),
    Resumed: ({ id }) => (model.busy ? { model } : { model: { ...model, busy: true }, commands: [Resume({ id })] }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // Spend lands with each model step a run commits; that, and every state a run reaches (a pause), is the signal
    // to read the statuses again.
    budgetRefresh: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { fromNow: true })))).pipe(
            Stream.filter(watched => watched.event._tag === 'Lifecycle' || (watched.event.status === 'committed' && watched.event.name.endsWith(':model'))),
            Stream.map(() => Message.Refresh()),
            Stream.catch(() => Stream.empty),
          ),
      },
    ),
  }))

const amounts: Record<BudgetMetric, (value: number) => string> = {
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000_000 ? 4 : 2)}`,
  tokens: value => `${value} tokens`,
  calls: value => `${value} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
}

const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)

const ActionStyle = Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' })
const PrimaryStyle = Recipes.Button.style({ variant: 'solid', tone: 'accent', size: 'sm' })

const fieldBase = {
  boxSizing: 'border-box',
  minHeight: '32px',
  paddingBlock: 0.5,
  paddingInline: 1,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  _focus: { borderColor: 'border-strong' },
  phone: { minHeight: '44px' },
} as const

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 2,
    rowGap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, fontSize: 'md' }),
  id: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  meter: css.class({ height: '6px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  fill: css.class({
    height: '100%',
    backgroundColor: 'accent',
    '&[data-state="alert"]': { backgroundColor: 'warning' },
    '&[data-state="exhausted"]': { backgroundColor: 'danger' },
  }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap' }),
  form: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(5, minmax(0, 1fr)) auto',
    gap: 1,
    alignItems: 'end',
    phone: { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' },
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'xs', color: 'fg-muted' }),
  input: css.class(fieldBase, { width: '100%' }),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '30px',
    paddingInline: 1,
    borderRadius: 'full',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    '&[data-state="alert"]': { borderColor: 'warning', color: 'fg' },
    '&[data-state="exhausted"]': { borderColor: 'danger', color: 'danger-ink' },
  }),
}

const selectField = <A extends string>(options: {
  readonly id: string
  readonly label: string
  readonly field: typeof DraftField.Type
  readonly value: A
  readonly values: ReadonlyArray<A>
  readonly h: HtmlBuilder<Message>
}) =>
  options.h.label(
    [options.h.Class(styles.field), options.h.For(options.id)],
    [
      options.label,
      options.h.select(
        [options.h.Id(options.id), options.h.Class(styles.input), options.h.OnChange(value => Message.Drafted({ field: options.field, value }))],
        options.values.map(value => options.h.option([options.h.Value(value), options.h.Selected(value === options.value)], [value])),
      ),
    ],
  )

const statusRow = (status: BudgetStatus, entry: BudgetEntry | undefined, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    `${status.id}:${status.subject ?? '*'}`,
    [h.Class(styles.row), h.DataAttribute('state', status.state)],
    [
      h.div(
        [h.Class(styles.text)],
        [
          h.span([h.Class(classes(styles.id, truncate))], [`${status.id} · ${status.scope}${status.subject === null ? '' : ` ${status.subject}`}`]),
          h.div(
            [h.Class(styles.meter), h.Role('meter'), h.AriaLabel(`${status.id} ${status.percent}% spent`)],
            [h.div([h.Class(styles.fill), h.DataAttribute('state', status.state), h.Style({ width: `${Math.min(100, status.percent)}%` })], [])],
          ),
          h.span(
            [h.Class(styles.meta)],
            [
              `${amount(status.metric, status.spent)} of ${amount(status.metric, status.limit)} · ${status.percent}% · ${status.window}${status.forecast === null ? '' : ` · forecast ${amount(status.metric, status.forecast)}`}${status.held.length === 0 ? '' : ` · ${status.held.length} held`}`,
            ],
          ),
        ],
      ),
      h.div(
        [h.Class(styles.actions)],
        [
          ...(status.held.length === 0
            ? []
            : [
                Button.view(
                  { label: 'Resume', style: ActionStyle, onClick: Message.Resumed({ id: status.id }), attributes: { button: [h.Id(`resume-${status.id}`)] } },
                  h,
                ),
              ]),
          ...(entry?.source === 'stored'
            ? [
                Button.view(
                  {
                    label: 'Remove',
                    style: ActionStyle,
                    onClick: Message.Removed({ id: status.id }),
                    attributes: { button: [h.Id(`remove-${status.id}`), h.AriaLabel(`Remove budget ${status.id}`)] },
                  },
                  h,
                ),
              ]
            : []),
        ],
      ),
    ],
  )

const view = defineView<Model, Message>((model, h) => {
  if (model.available === 'off')
    return h.section(
      [h.Id('budgets'), h.Class(settingsPanel)],
      [
        h.p([h.Class(settingsNote)], ['Budgets are off.']),
        h.div(
          [h.Class(styles.actions)],
          [Button.view({ label: 'Turn on budgets', style: PrimaryStyle, onClick: Message.TurnedOn(), attributes: { button: [h.Id('budgets-turn-on')] } }, h)],
        ),
        model.error === '' ? h.p([h.Id('budgets-error')], []) : h.p([h.Id('budgets-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
      ],
    )
  const byId = new Map(model.entries.map(entry => [entry.budget.id, entry] as const))
  const shown = new Set(model.statuses.map(status => status.id))
  return h.section(
    [h.Id('budgets'), h.Class(settingsPanel)],
    [
      model.statuses.length === 0
        ? h.p([h.Id('budgets-empty'), h.Class(settingsNote)], [model.entries.length === 0 ? 'No budgets yet.' : 'No spend in the current windows.'])
        : h.ul(
            [h.Id('budgets-list'), h.Class(styles.list)],
            model.statuses.map(status => statusRow(status, byId.get(status.id), h)),
          ),
      ...(model.entries.some(entry => !shown.has(entry.budget.id))
        ? [
            h.p(
              [h.Class(settingsNote)],
              [
                `Not spent yet: ${model.entries
                  .filter(entry => !shown.has(entry.budget.id))
                  .map(entry => `${entry.budget.id} (${amount(entry.budget.metric, entry.budget.limit)} per ${entry.budget.window})`)
                  .join(', ')}`,
              ],
            ),
          ]
        : []),
      h.h3([h.Class(styles.heading)], ['Set a budget']),
      h.div(
        [h.Id('budget-form'), h.Class(styles.form)],
        [
          h.label(
            [h.Class(styles.field), h.For('budget-id')],
            [
              'Id',
              h.input([
                h.Id('budget-id'),
                h.Class(styles.input),
                h.Type('text'),
                h.Value(model.draft.id),
                h.OnInput(value => Message.Drafted({ field: 'id', value })),
              ]),
            ],
          ),
          selectField({ id: 'budget-scope', label: 'Scope', field: 'scope', value: model.draft.scope, values: BudgetScope.literals, h }),
          selectField({ id: 'budget-metric', label: 'Metric', field: 'metric', value: model.draft.metric, values: BudgetMetric.literals, h }),
          selectField({ id: 'budget-window', label: 'Window', field: 'window', value: model.draft.window, values: BudgetWindow.literals, h }),
          h.label(
            [h.Class(styles.field), h.For('budget-limit')],
            [
              'Limit',
              h.input([
                h.Id('budget-limit'),
                h.Class(styles.input),
                h.Type('number'),
                h.Min('0'),
                h.Value(model.draft.limit),
                h.OnInput(value => Message.Drafted({ field: 'limit', value })),
              ]),
            ],
          ),
          Button.view({ label: 'Save', style: PrimaryStyle, onClick: Message.Saved(), attributes: { button: [h.Id('budget-save')] } }, h),
        ],
      ),
      model.error === '' ? h.p([h.Id('budgets-error')], []) : h.p([h.Id('budgets-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  )
})

/** Settings › Budgets: every budget's spend in its window, held runs, and a form that creates or changes one. */
export const Budgets = Bundle.make('Budgets', {
  Model,
  Message,
  init: () => ({ model: { available: 'loading', entries: [], statuses: [], draft: draftInitial, busy: false, error: '' }, commands: [Load()] }),
  update,
  subscriptions,
  view,
})

export type BudgetsModel = Model

/**
 * The thread header's chip: the fullest budget a call on this thread counts against (the installation's, or the
 * thread's own), as a percent. Nothing shows while no budget covers the thread.
 */
export const budgetIndicator = <M>(budgets: Model, threadId: string, h: HtmlBuilder<M>) => {
  const covering = budgets.statuses.filter(status => status.scope === 'installation' || (status.scope === 'thread' && status.subject === threadId))
  const fullest = covering.toSorted((left, right) => right.percent - left.percent)[0]
  if (fullest === undefined || threadId === '') return h.span([h.Id('budget-indicator'), h.Hidden(true)], [])
  return h.span(
    [
      h.Id('budget-indicator'),
      h.Class(styles.chip),
      h.DataAttribute('state', fullest.state),
      h.Title(`Budget ${fullest.id}: ${amount(fullest.metric, fullest.spent)} of ${amount(fullest.metric, fullest.limit)} this ${fullest.window}`),
    ],
    [`${fullest.percent}%`],
  )
}
