import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  BudgetEntry,
  budgetsList,
  BudgetMetric,
  BudgetScope,
  BudgetStatus,
  budgetsStatus,
  BudgetWindow,
  budgetsRemove,
  budgetsResume,
  budgetsSet,
} from '@maocode/budgets/contracts'
import { configSet } from '@maocode/config/contracts'
import { runsWatch } from '@maocode/runs/contracts'
import { Context, Effect, Schema, Stream } from 'effect'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { amount } from '../shell/chrome.ts'

/** The form's draft, and the field a `Drafted` message moves; the shell has no copy of it. */
const Draft = Schema.Struct({ id: Schema.String, scope: BudgetScope, metric: BudgetMetric, window: BudgetWindow, limit: Schema.String })
type Draft = typeof Draft.Type
const DraftField = Schema.Literals(['id', 'scope', 'metric', 'window', 'limit'])
type DraftField = typeof DraftField.Type

/**
 * Settings › Budgets as an Effect UI island (`effect-ui/island.ts`): every budget's spend in its window, held runs, and
 * the form that creates or changes one, over `budgets.list`, `budgets.status`, `budgets.set`, `budgets.remove`,
 * `budgets.resume` and the `budgets.enabled` switch. The shell hands it no props; it reads and writes through the page's
 * connection, and tells the page when a write moved what its header chip shows (`plans/30-effect-ui.md`, phase 1).
 */
export const BudgetsMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(BudgetEntry), statuses: Schema.Array(BudgetStatus) },
  Off: {},
  Failed: { message: Schema.String },
  Drafted: { field: DraftField, value: Schema.String },
  Saved: {},
  Removed: { id: Schema.String },
  Resumed: { id: Schema.String },
  AddAsked: {},
  FormFocused: {},
  Refresh: {},
})

/** What the island tells the page: a write moved the spend, so its header chip reads the statuses again. */
export const BudgetsEvents = UiSchema.TaggedEnum({ Changed: {} })

export class LoadBudget extends Command.Service<LoadBudget>()('budgets-island/LoadBudget', {
  args: {},
  success: BudgetsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.all([client.invoke(budgetsList, {}), client.invoke(budgetsStatus, {})]).pipe(
          // A missing operation means the plugin is off, the state the panel draws as an empty list.
          Effect.match({
            onSuccess: ([entries, statuses]) => BudgetsMessage.Loaded({ entries, statuses }),
            onFailure: () => BudgetsMessage.Off(),
          }),
        )
    }),
  )
}

/** One write, then the same read the init does; a read failure is still "off", a write failure names its reason. */
const writeThenLoad = <A, E>(client: Context.Service.Shape<typeof KernelClient>, write: Effect.Effect<A, E>) =>
  write.pipe(
    Effect.andThen(Effect.all([client.invoke(budgetsList, {}), client.invoke(budgetsStatus, {})])),
    Effect.match({
      onSuccess: ([entries, statuses]) => BudgetsMessage.Loaded({ entries, statuses }),
      onFailure: error => BudgetsMessage.Failed({ message: describeError(error) }),
    }),
  )

/** Defining the first budget is the opt-in: while the plugin is off, saving turns it on (live) before storing the budget. */
export class SaveBudget extends Command.Service<SaveBudget>()('budgets-island/SaveBudget', {
  args: { draft: Draft, enable: Schema.Boolean },
  success: BudgetsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ draft, enable }: { readonly draft: Draft; readonly enable: boolean }) =>
        writeThenLoad(
          client,
          (enable ? client.invoke(configSet, { key: 'budgets.enabled', value: true }) : Effect.void).pipe(
            Effect.andThen(
              client.invoke(budgetsSet, {
                budget: { id: draft.id.trim(), scope: draft.scope, metric: draft.metric, window: draft.window, limit: Number(draft.limit) },
              }),
            ),
          ),
        )
    }),
  )
}

export class RemoveBudget extends Command.Service<RemoveBudget>()('budgets-island/RemoveBudget', {
  args: { id: Schema.String },
  success: BudgetsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) => writeThenLoad(client, client.invoke(budgetsRemove, { id, confirm: true }))
    }),
  )
}

export class ResumeBudget extends Command.Service<ResumeBudget>()('budgets-island/ResumeBudget', {
  args: { id: Schema.String },
  success: BudgetsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) => writeThenLoad(client, client.invoke(budgetsResume, { id }))
    }),
  )
}

/** The empty list's one action: the caret goes to the form's first field, so typing sets the budget up. */
const BudgetIdField = Html.ref('BudgetIdField', 'input')

const draftInitial: Draft = { id: '', scope: 'thread', metric: 'costMicros', window: 'day', limit: '' }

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
  input: css.class(
    {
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
    },
    { width: '100%' },
  ),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
}

const BudgetsDef = Html.component({
  name: 'Budgets',
  model: Schema.Struct({
    /** `off` while no budget is defined (the plugin is not loaded): saving the first one turns it on. */
    available: Schema.Literals(['loading', 'off', 'on']),
    entries: Schema.Array(BudgetEntry),
    statuses: Schema.Array(BudgetStatus),
    draft: Draft,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: BudgetsMessage,
  events: BudgetsEvents,
})

const selectField = BudgetsDef.fragment(
  (
    h,
    options: {
      readonly id: string
      readonly label: string
      readonly field: DraftField
      readonly value: string
      readonly values: ReadonlyArray<string>
    },
  ) =>
    h.label
      .class(styles.field)
      .attr('for', options.id)
      .children(
        options.label,
        h.select
          .attr('id', options.id)
          .class(styles.input)
          .attr('value', options.value)
          .on('change', ({ value }) => BudgetsMessage.Drafted({ field: options.field, value }))
          .children(
            options.values.map(value =>
              h.option
                .attr('value', value)
                .selected(value === options.value)
                .children(value),
            ),
          ),
      ),
)

const statusRow = BudgetsDef.fragment((h, status: BudgetStatus, entry: BudgetEntry | undefined) =>
  h.li
    .key(`${status.id}:${status.subject ?? '*'}`)
    .class(styles.row)
    .attr('data-state', status.state)
    .children(
      h.div.class(styles.text).children(
        h.span.class(classes(styles.id, truncate)).children(`${status.id} · ${status.scope}${status.subject === null ? '' : ` ${status.subject}`}`),
        h.div
          .class(styles.meter)
          .attr('role', 'meter')
          .attr('aria-label', `${status.id} ${status.percent}% spent`)
          .children(
            h.div
              .class(styles.fill)
              .attr('data-state', status.state)
              .style({ width: `${Math.min(100, status.percent)}%` })
              .children(),
          ),
        h.span
          .class(styles.meta)
          .children(
            `${amount(status.metric, status.spent)} of ${amount(status.metric, status.limit)} · ${status.percent}% · ${status.window}${status.forecast === null ? '' : ` · forecast ${amount(status.metric, status.forecast)}`}${status.held.length === 0 ? '' : ` · ${status.held.length} held`}`,
          ),
      ),
      h.div.class(styles.actions).children(
        ...(status.held.length === 0
          ? []
          : [
              Button(h, { props: { type: 'button' }, onPress: BudgetsMessage.Resumed({ id: status.id }) })
                .attr('id', `resume-${status.id}`)
                .class(buttonClasses.secondarySm)
                .children('Resume'),
            ]),
        ...(entry?.source === 'stored'
          ? [
              Button(h, { props: { type: 'button' }, onPress: BudgetsMessage.Removed({ id: status.id }) })
                .attr('id', `remove-${status.id}`)
                .attr('aria-label', `Remove budget ${status.id}`)
                .class(buttonClasses.secondarySm)
                .children('Remove'),
            ]
          : []),
      ),
    ),
)

export const BudgetsNoDeps = BudgetsDef.make({
  init: $ => $.set({ available: 'loading', entries: [], statuses: [], draft: draftInitial, busy: false, error: '' }).run(LoadBudget.make()),
  update: {
    Refresh: $ => $.run(LoadBudget.make()),
    Loaded: ($, { entries, statuses }) => $.evolve({ available: 'on', entries, statuses, busy: false, error: '' }),
    Off: $ => $.evolve({ available: 'off', busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Drafted: ($, { field, value }) => $.evolve({ draft: draft => Schema.decodeUnknownSync(Draft)({ ...draft, [field]: value }) }),
    Saved: $ =>
      $.model.busy || $.model.draft.id.trim() === '' || $.model.draft.limit.trim() === ''
        ? $.evolve({ error: $.model.busy ? $.model.error : 'Give the budget an id and a limit.' })
        : $.evolve({ busy: true, error: '' })
            .run(SaveBudget.make({ draft: $.model.draft, enable: $.model.available === 'off' }))
            .emit(BudgetsEvents.Changed()),
    Removed: ($, { id }) => ($.model.busy ? $ : $.evolve({ busy: true }).run(RemoveBudget.make({ id })).emit(BudgetsEvents.Changed())),
    Resumed: ($, { id }) => ($.model.busy ? $ : $.evolve({ busy: true }).run(ResumeBudget.make({ id })).emit(BudgetsEvents.Changed())),
    AddAsked: $ => $.run(HtmlCommand.focus(BudgetIdField, () => BudgetsMessage.FormFocused())),
    FormFocused: $ => $,
  },
  subscriptions: () => [
    // Spend lands with each model step a run commits; that, and every state a run reaches (a pause), is the signal
    // to read the statuses again.
    Subscription.make(
      'budgetRefresh',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { fromNow: true })))).pipe(
        Stream.filter(
          watched =>
            watched.event._tag === 'Lifecycle' ||
            (watched.event._tag === 'Activity' && watched.event.status === 'committed' && watched.event.name.endsWith(':model')),
        ),
        Stream.map(() => BudgetsMessage.Refresh()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) => {
    const byId = new Map(model.entries.map(entry => [entry.budget.id, entry] as const))
    const shown = new Set(model.statuses.map(status => status.id))
    return h.section
      .attr('id', 'budgets')
      .class(settingsPanel)
      .children(
        model.statuses.length === 0
          ? h.div.attr('id', 'budgets-empty-block').children(
              h.p
                .attr('id', 'budgets-empty')
                .class(settingsNote)
                .children(model.entries.length === 0 ? 'No budgets yet.' : 'No spend in the current windows.'),
              // No budget at all: the form under this line is the next step, so its action puts the caret in it.
              ...(model.entries.length === 0
                ? [
                    Button(h, { props: { type: 'button' }, onPress: BudgetsMessage.AddAsked() })
                      .attr('id', 'budgets-add')
                      .class(buttonClasses.primarySm)
                      .children('Add a budget'),
                  ]
                : []),
            )
          : h.ul
              .attr('id', 'budgets-list')
              .class(styles.list)
              .children(...model.statuses.map(status => statusRow(h, status, byId.get(status.id)))),
        ...(model.entries.some(entry => !shown.has(entry.budget.id))
          ? [
              h.p.class(settingsNote).children(
                `Not spent yet: ${model.entries
                  .filter(entry => !shown.has(entry.budget.id))
                  .map(entry => `${entry.budget.id} (${amount(entry.budget.metric, entry.budget.limit)} per ${entry.budget.window})`)
                  .join(', ')}`,
              ),
            ]
          : []),
        h.h3.class(styles.heading).children('Set a budget'),
        h.div
          .attr('id', 'budget-form')
          .class(styles.form)
          .children(
            h.label
              .class(styles.field)
              .attr('for', 'budget-id')
              .children(
                'Id',
                h.input
                  .attr('id', 'budget-id')
                  .class(styles.input)
                  .attr('type', 'text')
                  .value(model.draft.id)
                  .ref(BudgetIdField)
                  .on('input', ({ value }) => BudgetsMessage.Drafted({ field: 'id', value })),
              ),
            selectField(h, { id: 'budget-scope', label: 'Scope', field: 'scope', value: model.draft.scope, values: BudgetScope.literals }),
            selectField(h, { id: 'budget-metric', label: 'Metric', field: 'metric', value: model.draft.metric, values: BudgetMetric.literals }),
            selectField(h, { id: 'budget-window', label: 'Window', field: 'window', value: model.draft.window, values: BudgetWindow.literals }),
            h.label
              .class(styles.field)
              .attr('for', 'budget-limit')
              .children(
                'Limit',
                h.input
                  .attr('id', 'budget-limit')
                  .class(styles.input)
                  .attr('type', 'number')
                  .attr('min', '0')
                  .value(model.draft.limit)
                  .on('input', ({ value }) => BudgetsMessage.Drafted({ field: 'limit', value })),
              ),
            Button(h, { props: { type: 'button' }, onPress: BudgetsMessage.Saved() })
              .attr('id', 'budget-save')
              .class(buttonClasses.primarySm)
              .children('Save'),
          ),
        model.error === '' ? h.p.attr('id', 'budgets-error') : h.p.attrs({ id: 'budgets-error', role: 'alert' }).class(inlineError).children(model.error),
      )
  },
})

/** Budgets on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Budgets = BudgetsNoDeps.pipe(Component.provide([LoadBudget.layer, SaveBudget.layer, RemoveBudget.layer, ResumeBudget.layer]))
