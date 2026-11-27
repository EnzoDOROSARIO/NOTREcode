// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { BudgetEntry, BudgetStatus } from '@maocode/budgets/contracts'
import { Effect } from 'effect'
import { BudgetsEvents, BudgetsMessage, BudgetsNoDeps, LoadBudget, RemoveBudget, ResumeBudget, SaveBudget } from '../src/web/views/budgets-component.ts'

const entry = {
  budget: { id: 'web-tokens', scope: 'installation', metric: 'tokens', window: 'day', limit: 100_000 },
  source: 'stored',
} satisfies typeof BudgetEntry.Type
const status: typeof BudgetStatus.Type = {
  id: 'web-tokens',
  scope: 'installation',
  subject: null,
  metric: 'tokens',
  window: 'day',
  limit: 100_000,
  spent: 42_000,
  remaining: 58_000,
  percent: 42,
  state: 'ok',
  windowStart: 0,
  windowEnd: 1,
  forecast: null,
  overrides: 0,
  held: [],
}
const held: typeof BudgetStatus.Type = {
  ...status,
  id: 'held-tokens',
  state: 'exhausted',
  percent: 100,
  held: [{ runId: 'run-1', mode: 'paused', reason: 'the budget is exhausted', at: 1 }],
}

const addBudget = HtmlLocator.role('button', { name: 'Add a budget' })

describe('Budgets on Effect UI', () => {
  it.effect('scene: with no budget it offers Add a budget, which focuses the form under it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, BudgetsMessage.Loaded({ entries: [], statuses: [] }))
        .expect(Locator.text('No budgets yet.'))
        .toExist()
        .click(addBudget)
        .expectHas(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: false })
        .expect(addBudget)
        .toExist()
    }),
  )

  it.effect('scene: a budget row names its spend and state, and a held one offers Resume', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, BudgetsMessage.Loaded({ entries: [entry], statuses: [status, held] }))
        .expect(Locator.text('42000 tokens of 100000 tokens · 42% · day'))
        .toExist()
        .expect(Locator.attr('data-state', 'exhausted'))
        .toExist()
        .click(Locator.attr('id', 'resume-held-tokens'))
        .expectExact(ResumeBudget.make({ id: 'held-tokens' }))
        .emitted(BudgetsEvents.Changed())
        .resolve(ResumeBudget, BudgetsMessage.Loaded({ entries: [entry], statuses: [status] }))
        .expect(Locator.attr('id', 'resume-held-tokens'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a stored budget ships Remove, and a failed write shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, BudgetsMessage.Loaded({ entries: [entry], statuses: [status] }))
        .click(Locator.attr('id', 'remove-web-tokens'))
        .expectExact(RemoveBudget.make({ id: 'web-tokens' }))
        .emitted(BudgetsEvents.Changed())
        .resolve(RemoveBudget, BudgetsMessage.Failed({ message: 'Disconnected: retry' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disconnected: retry')
    }),
  )

  it.effect('story: a form save rides the enable switch when budgets are off, and a run refresh reads the statuses again', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(BudgetsNoDeps, {})
      assert.deepStrictEqual(s.subscriptions, ['budgetRefresh'])
      s.resolve(LoadBudget, BudgetsMessage.Off())
        .send(BudgetsMessage.Drafted({ field: 'id', value: 'held-tokens' }))
        .send(BudgetsMessage.Drafted({ field: 'limit', value: '100000' }))
        .send(BudgetsMessage.Saved())
        .expectExact(SaveBudget.make({ draft: { id: 'held-tokens', scope: 'thread', metric: 'costMicros', window: 'day', limit: '100000' }, enable: true }))
        .emitted(BudgetsEvents.Changed())
        .resolve(SaveBudget, BudgetsMessage.Loaded({ entries: [entry], statuses: [status] }))
      assert.strictEqual(s.model.available, 'on')
      s.send(BudgetsMessage.Refresh()).expectExact(LoadBudget)
      s.resolve(LoadBudget, BudgetsMessage.Loaded({ entries: [], statuses: [] }))
      assert.strictEqual(s.model.statuses.length, 0)
    }),
  )
})
