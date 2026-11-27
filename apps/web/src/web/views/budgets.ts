import { BudgetMetric, BudgetStatus, budgetsStatus } from '@maocode/budgets/contracts'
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

/**
 * The shell's side of Settings › Budgets: the statuses its thread-header chip and its palette read, because the panel
 * itself is an Effect UI island (`budgets-component.ts`) that reads and writes its own data. Its update and view still
 * load with the settings chunk (`budgets-body.ts`).
 */
export const Model = Schema.Struct({
  /** The spend of every budget that covers a thread: what the header chip and the palette's held budgets show. */
  statuses: Schema.Array(BudgetStatus),
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Refresh: {},
  Loaded: { statuses: Schema.Array(BudgetStatus) },
  Off: {},
  /** The island wrote a budget: the statuses it shows are the ones the chip needs. */
  Changed: {},
})
export type Message = typeof Message.Type

/** The statuses; a missing `budgets.status` means the budgets plugin is off, and nothing covers a thread. */
const load = KernelClient.use(client => client.invoke(budgetsStatus, {})).pipe(
  Effect.map(result => Message.Loaded({ statuses: result })),
  Effect.catch(() => Effect.succeed(Message.Off())),
)

export const Load = Command.define('LoadBudgets', { messages: [Message.Loaded, Message.Off], execute: load })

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

const amounts = {
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000_000 ? 4 : 2)}`,
  tokens: value => `${value} tokens`,
  calls: value => `${value} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
} satisfies Record<BudgetMetric, (value: number) => string>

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
 * Settings › Budgets: every budget's spend in its window, held runs, and a form that creates or changes one, all inside
 * an Effect UI island (`budgets-component.ts`); the header chip below stays with the page.
 */
export const Budgets = placeable(
  Bundle.lazy(
    {
      name: 'Budgets',
      Model,
      Message,
      init: () => ({ model: { statuses: [] }, commands: [Load()] }),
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
