import { BudgetEntry, BudgetMetric, BudgetScope, BudgetStatus, BudgetWindow, budgetsList, budgetsStatus } from '@maocode/budgets/contracts'
import { runsWatch } from '@maocode/runs/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { css } from '../design/css.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'
import { scopedId } from '../id-scope.ts'

export const Draft = Schema.Struct({ id: Schema.String, scope: BudgetScope, metric: BudgetMetric, window: BudgetWindow, limit: Schema.String })
export type Draft = typeof Draft.Type
export const DraftField = Schema.Literals(['id', 'scope', 'metric', 'window', 'limit'])

export const Model = Schema.Struct({
  /** `off` while no budget is defined (the plugin is not loaded): saving the first one turns it on. */
  available: Schema.Literals(['loading', 'off', 'on']),
  entries: Schema.Array(BudgetEntry),
  statuses: Schema.Array(BudgetStatus),
  draft: Draft,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Refresh: {},
  Loaded: { entries: Schema.Array(BudgetEntry), statuses: Schema.Array(BudgetStatus) },
  Off: {},
  Failed: { message: Schema.String },
  Drafted: { field: DraftField, value: Schema.String },
  Saved: {},
  Removed: { id: Schema.String },
  Resumed: { id: Schema.String },
  /** The empty list's "Add a budget": focus the form's first field. */
  AddAsked: {},
  /** The form's first field has the caret (the focus Command's result). */
  FormFocused: {},
})
export type Message = typeof Message.Type

export const load = KernelClient.use(client =>
  Effect.gen(function* () {
    const entries = yield* client.invoke(budgetsList, {})
    const statuses = yield* client.invoke(budgetsStatus, {})
    return Message.Loaded({ entries, statuses })
  }),
).pipe(Effect.catch(() => Effect.succeed(Message.Off())))

export const Load = Command.define('LoadBudgets', { messages: [Message.Loaded, Message.Off], execute: load })

const draftInitial: Draft = { id: '', scope: 'thread', metric: 'costMicros', window: 'day', limit: '' }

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
            Stream.filter(
              watched =>
                watched.event._tag === 'Lifecycle' ||
                (watched.event._tag === 'Activity' && watched.event.status === 'committed' && watched.event.name.endsWith(':model')),
            ),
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

export const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)

const chip = css.class({
  display: 'inline-flex',
  flex: 'none',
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
  phone: { paddingInline: 0.75 },
  '&[data-state="alert"]': { borderColor: 'warning', color: 'fg' },
  '&[data-state="exhausted"]': { borderColor: 'danger', color: 'danger-ink' },
})

/**
 * Settings › Budgets: every budget's spend in its window, held runs, and a form that creates or changes one. Its update and
 * view load with the settings chunk (`budgets-body.ts`); the header chip below stays with the page.
 */
export const Budgets = placeable(
  Bundle.lazy(
    {
      name: 'Budgets',
      Model,
      Message,
      init: () => ({ model: { available: 'loading', entries: [], statuses: [], draft: draftInitial, busy: false, error: '' }, commands: [Load()] }),
      subscriptions,
    },
    () => import('./budgets-body.ts').then(chunk => chunk.body),
  ),
)

export type BudgetsModel = Model

/**
 * The thread header's chip: the fullest budget a call on this thread counts against (the installation's, or the
 * thread's own), as a percent. Nothing shows while no budget covers the thread.
 */
export const budgetIndicator = <M>(budgets: Model, threadId: string, h: HtmlBuilder<M>) => {
  const covering = budgets.statuses.filter(status => status.scope === 'installation' || (status.scope === 'thread' && status.subject === threadId))
  const fullest = covering.toSorted((left, right) => right.percent - left.percent)[0]
  if (fullest === undefined || threadId === '') return h.span([h.Id(scopedId('budget-indicator')), h.Hidden(true)], [])
  return h.span(
    [
      h.Id(scopedId('budget-indicator')),
      h.Class(chip),
      h.DataAttribute('state', fullest.state),
      h.Title(`Budget ${fullest.id}: ${amount(fullest.metric, fullest.spent)} of ${amount(fullest.metric, fullest.limit)} this ${fullest.window}`),
    ],
    [`${fullest.percent}%`],
  )
}
