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
  HeldRun,
} from '@maocode/budgets/contracts'
import { configSet } from '@maocode/config/contracts'
import { runsResume, runsRetry, runsWatch } from '@maocode/runs/contracts'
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

/** Which resume a confirm holds: every run a budget holds (`runId: null`), or one of them, whose mode names its command. */
const ResumeAsk = Schema.Struct({ id: Schema.String, runId: Schema.NullOr(Schema.String), mode: Schema.NullOr(HeldRun.fields.mode) })

/**
 * Settings › Budgets as an Effect UI island (`effect-ui/island.ts`): every budget's spend in its window, held runs, and
 * the form that creates or changes one, over `budgets.list`, `budgets.status`, `budgets.set`, `budgets.remove`,
 * `budgets.resume` and the `budgets.enabled` switch. The shell hands it no props; it reads and writes through the page's
 * connection, and tells the page when a write moved what its header chip shows (`plans/30-effect-ui.md`, phase 1).
 */
export const BudgetsMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(BudgetEntry), statuses: Schema.Array(BudgetStatus), note: Schema.optionalKey(Schema.String) },
  Off: {},
  Failed: { message: Schema.String },
  Drafted: { field: DraftField, value: Schema.String },
  Saved: {},
  Removed: { id: Schema.String },
  ResumeAsked: { id: Schema.String, runId: Schema.NullOr(Schema.String), mode: Schema.NullOr(HeldRun.fields.mode) },
  ResumeCancelled: {},
  ResumeConfirmed: { id: Schema.String, runId: Schema.NullOr(Schema.String), mode: Schema.NullOr(HeldRun.fields.mode) },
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

/** One resume, then the same read the init does: what it did is the note the panel says inline, a failure names its reason. */
const resumeThenLoad = <A, E>(client: Context.Service.Shape<typeof KernelClient>, write: Effect.Effect<A, E>, note: (value: A) => string) =>
  write.pipe(
    Effect.map(note),
    Effect.andThen(note =>
      Effect.all([client.invoke(budgetsList, {}), client.invoke(budgetsStatus, {})]).pipe(
        Effect.match({
          onSuccess: ([entries, statuses]) => BudgetsMessage.Loaded({ entries, statuses, note }),
          onFailure: error => BudgetsMessage.Failed({ message: describeError(error) }),
        }),
      ),
    ),
    Effect.catch(error => Effect.succeed(BudgetsMessage.Failed({ message: describeError(error) }))),
  )

/**
 * What a budget-wide resume did, in the person's words: how many runs it continued, which it released because they are
 * held no longer, and which it could not continue. One formatter for the one action: Settings › Budgets shows it inline
 * and the palette reports the same words for the same outcome, so the two surfaces cannot drift apart.
 */
export const resumedNote = (outcome: {
  readonly resumed: ReadonlyArray<string>
  readonly released: ReadonlyArray<string>
  readonly failed: ReadonlyArray<{ readonly runId: string; readonly error: string }>
}) =>
  [
    outcome.resumed.length === 0 ? 'No run resumed.' : `${outcome.resumed.length} resumed: ${outcome.resumed.join(', ')}`,
    ...(outcome.released.length === 0 ? [] : [`${outcome.released.length} released, no longer held: ${outcome.released.join(', ')}`]),
    ...outcome.failed.map(failure => `${failure.runId} could not resume — ${failure.error}`),
  ].join(' · ')

/**
 * What one held run's `runs.resume` (a paused one) or `runs.retry` (a refused one) did: the mode says which command ran,
 * and both say where the next call is checked. Shared with the palette's `page.budget.resumerun`, for the same reason as
 * `resumedNote`.
 */
export const resumedRunNote = (resumed: { readonly budgetId: string; readonly runId: string; readonly mode: HeldRun['mode'] }) =>
  `${resumed.runId} ${resumed.mode === 'paused' ? 'resumed' : 'retried'} — its next call is checked against ${resumed.budgetId} again.`

export class ResumeBudget extends Command.Service<ResumeBudget>()('budgets-island/ResumeBudget', {
  args: { id: Schema.String },
  success: BudgetsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) => resumeThenLoad(client, client.invoke(budgetsResume, { id }), resumedNote)
    }),
  )
}

/**
 * One held run continued on its own: a paused run resumes with `runs.resume`, a refused one retries the call that was
 * refused with `runs.retry` — the two commands `mao budgets status` names for it. The next call is checked against the
 * budget again, so this spends whatever it allows.
 */
export class ResumeHeldRun extends Command.Service<ResumeHeldRun>()('budgets-island/ResumeHeldRun', {
  args: { id: Schema.String, runId: Schema.String, mode: HeldRun.fields.mode },
  success: BudgetsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, runId, mode }: { readonly id: string; readonly runId: string; readonly mode: HeldRun['mode'] }) =>
        resumeThenLoad(client, mode === 'paused' ? client.invoke(runsResume, { runId }) : client.invoke(runsRetry, { runId }), () =>
          resumedRunNote({ budgetId: id, runId, mode }),
        )
    }),
  )
}

/** The empty list's one action: the caret goes to the form's first field, so typing sets the budget up. */
const BudgetIdField = Html.ref('BudgetIdField', 'input')

const draftInitial: Draft = { id: '', scope: 'thread', metric: 'costMicros', window: 'day', limit: '' }

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  item: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    phone: { paddingInline: 1.25 },
  }),
  /** One column: the settings panel is ~470 px, so an action beside the text truncated the budget's own id. */
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    alignItems: 'center',
    rowGap: 0.75,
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
  /** The runs one budget holds: one card each, so a phone scrolls them rather than reading a comma list. */
  held: css.class({ display: 'grid', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  heldCard: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 2,
    rowGap: 0.75,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    phone: { gridTemplateColumns: 'minmax(0, 1fr)', paddingInline: 1 },
  }),
  /** The confirm a resume asks for: what it costs, then the two answers. */
  confirm: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    phone: { gridTemplateColumns: 'minmax(0, 1fr)', paddingInline: 1 },
  }),
  confirmText: css.class({ margin: 0, fontSize: 'sm' }),
  heldItem: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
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

const BudgetsModel = Schema.Struct({
  /** `off` while no budget is defined (the plugin is not loaded): saving the first one turns it on. */
  available: Schema.Literals(['loading', 'off', 'on']),
  entries: Schema.Array(BudgetEntry),
  statuses: Schema.Array(BudgetStatus),
  draft: Draft,
  busy: Schema.Boolean,
  error: Schema.String,
  /** The resume a press asked for, waiting for its confirm; nothing is invoked while it is set. */
  confirming: Schema.NullOr(ResumeAsk),
  /** What the last resume did, said inline; '' until one runs. */
  note: Schema.String,
})
type BudgetsModel = typeof BudgetsModel.Type

const BudgetsDef = Html.component({
  name: 'Budgets',
  model: BudgetsModel,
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

/** The id of the control that asks for a resume, and of the confirm it opens: one run, or everything a budget holds. */
const resumeId = (statusId: string, runId: string | null) => (runId === null ? `resume-${statusId}` : `resume-run-${runId}`)

/** What a resume would do, in the person's words: the budget, the spend it is at, and that the next call is checked again. */
const resumeAsk = (status: BudgetStatus, runId: string | null) =>
  `${runId === null ? `Resume ${status.held.length} held run${status.held.length === 1 ? '' : 's'}` : `Resume run ${runId}`}? ${status.id} is ${status.state}: ${amount(status.metric, status.spent)} of ${amount(status.metric, status.limit)} (${status.window}). ${runId === null ? 'Their' : 'Its'} next call is checked again.`

/** Resuming spends again, so it is always asked: the confirm names what it continues, and Cancel leaves it held. */
const resumeConfirm = BudgetsDef.fragment((h, model: BudgetsModel, status: BudgetStatus, runId: string | null, mode: HeldRun['mode'] | null) => {
  const id = resumeId(status.id, runId)
  return h.div
    .attr('id', `${id}-ask`)
    .attr('role', 'group')
    .attr('aria-label', `Confirm resuming ${runId === null ? `the runs ${status.id} holds` : `run ${runId}`}`)
    .class(styles.confirm)
    .children(
      h.p.class(styles.confirmText).children(resumeAsk(status, runId)),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BudgetsMessage.ResumeConfirmed({ id: status.id, runId, mode }) })
          .attr('id', `${id}-confirm`)
          .class(buttonClasses.primarySm)
          .children(model.busy ? 'Resuming…' : 'Resume'),
        Button(h, { props: { type: 'button' }, onPress: BudgetsMessage.ResumeCancelled() })
          .attr('id', `${id}-cancel`)
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    )
})

/** One run a budget holds: what paused or refused it, and the two-resume question that continues it. */
const heldRun = BudgetsDef.fragment((h, model: BudgetsModel, status: BudgetStatus, run: HeldRun) => {
  const asking = model.confirming !== null && model.confirming.id === status.id && model.confirming.runId === run.runId
  return h.li
    .key(`${status.id}:${run.runId}`)
    .attr('data-run', run.runId)
    .attr('data-mode', run.mode)
    .class(styles.heldItem)
    .children(
      h.div.class(styles.heldCard).children(
        h.div.class(styles.text).children(
          h.span.class(classes(styles.id, truncate)).children(`${run.runId} · ${run.mode}`),
          // The engine's reason is a whole sentence: one line in the card, all of it on hover and to a reader.
          h.span.class(classes(styles.meta, truncate)).attr('title', run.reason).children(run.reason),
        ),
        Button(h, {
          props: { type: 'button', disabled: model.busy },
          onPress: BudgetsMessage.ResumeAsked({ id: status.id, runId: run.runId, mode: run.mode }),
        })
          .attr('id', resumeId(status.id, run.runId))
          .attr('aria-label', `Resume run ${run.runId}, held by ${status.id}`)
          .class(buttonClasses.secondarySm)
          .children(run.mode === 'paused' ? 'Resume' : 'Retry'),
      ),
      ...(asking ? [resumeConfirm(h, model, status, run.runId, run.mode)] : []),
    )
})

const statusRow = BudgetsDef.fragment((h, model: BudgetsModel, status: BudgetStatus, entry: BudgetEntry | undefined) => {
  const asking = model.confirming !== null && model.confirming.id === status.id && model.confirming.runId === null
  return h.li
    .key(`${status.id}:${status.subject ?? '*'}`)
    .class(styles.item)
    .attr('data-state', status.state)
    .children(
      h.div.class(styles.row).children(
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
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BudgetsMessage.ResumeAsked({ id: status.id, runId: null, mode: null }) })
                  .attr('id', resumeId(status.id, null))
                  .attr('aria-label', `Resume all ${status.held.length} runs ${status.id} holds`)
                  .class(buttonClasses.secondarySm)
                  .children('Resume all held by this budget'),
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
      ...(asking ? [resumeConfirm(h, model, status, null, null)] : []),
      ...(status.held.length === 0
        ? []
        : [
            h.ul
              .attr('id', `held-${status.id}`)
              .class(styles.held)
              .children(...status.held.map(run => heldRun(h, model, status, run))),
          ]),
    )
})

export const BudgetsNoDeps = BudgetsDef.make({
  init: $ =>
    $.set({ available: 'loading', entries: [], statuses: [], draft: draftInitial, busy: false, error: '', confirming: null, note: '' }).run(LoadBudget.make()),
  update: {
    Refresh: $ => $.run(LoadBudget.make()),
    Loaded: ($, { entries, statuses, note }) => $.evolve({ available: 'on', entries, statuses, busy: false, error: '', note: note ?? '' }),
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
    ResumeAsked: ($, { id, runId, mode }) => ($.model.busy ? $ : $.evolve({ confirming: { id, runId, mode } })),
    ResumeCancelled: $ => $.evolve({ confirming: null }),
    // A resume spends against a budget that is probably still exhausted: the confirm said so, and this is the press it asked for.
    ResumeConfirmed: ($, { id, runId, mode }) =>
      $.model.busy
        ? $
        : (runId === null || mode === null ? $.run(ResumeBudget.make({ id })) : $.run(ResumeHeldRun.make({ id, runId, mode })))
            .evolve({ busy: true, confirming: null, note: '' })
            .emit(BudgetsEvents.Changed()),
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
              .children(...model.statuses.map(status => statusRow(h, model, status, byId.get(status.id)))),
        // What the last resume did, where the row that asked for it is: a resumed run leaves the held list, and this says why.
        model.note === '' ? [] : h.p.attr('id', 'budgets-note').attr('role', 'status').class(styles.note).children(model.note),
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
export const Budgets = BudgetsNoDeps.pipe(Component.provide([LoadBudget.layer, SaveBudget.layer, RemoveBudget.layer, ResumeBudget.layer, ResumeHeldRun.layer]))
