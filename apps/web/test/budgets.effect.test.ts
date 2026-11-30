// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { BudgetEntry, BudgetStatus } from '@maocode/budgets/contracts'
import { Effect, Schema } from 'effect'
import scenes from '../../../plugins/budgets/ui/scenes.ts'
import { BudgetsEvents, BudgetsMessage, BudgetsNoDeps, LoadBudget, RemoveBudget, ResumeBudget, SaveBudget } from '../src/web/views/budgets-component.ts'

/**
 * The Budgets section (`plans/sandbox.md` chunk A, `plans/ui-parity.md`): every budget's spend in its window, the runs a
 * budget held, and the form that creates one — with the Remove and Resume each row offers.
 *
 * The values are the plugin's scenes (`plugins/budgets/ui/scenes.ts`): the same fixtures the browser showcase and the
 * screenshots render, decoded through the operations' own Schemas by the scene's fake kernel. A case asserts the same
 * text, the same commands and the same events as before — only where its data comes from changed.
 */

/** The declaration's scenes and states, so a renamed or dropped state fails here rather than in a capture. */
const declared = scenes.scenes.map(scene => `${scene.id} ${scene.state} ${scene.viewport}`)

/** The success fixture of one operation in one scene, or a failed test: a case never runs on a scene that lacks it. */
const outputOf = (scene: string, operation: string) => {
  const found = scenes.scenes.find(each => each.id === scene)
  assert.isDefined(found, `scene ${scene} is declared`)
  const fixture = found.fixtures.find(each => each.operation === operation)
  assert.isDefined(fixture, `${operation} is answered in scene ${scene}`)
  assert.isTrue(fixture.reply.ok, `${operation} succeeds in scene ${scene}`)
  return fixture.reply.ok ? fixture.reply.output : undefined
}

/** The `budgets.list` entries a scene shows, decoded through the operation's own Schema. */
const entriesOf = (scene: string): ReadonlyArray<BudgetEntry> => Schema.decodeUnknownSync(Schema.Array(BudgetEntry))(outputOf(scene, 'budgets.list'))

/** The `budgets.status` rows a scene shows, decoded through the operation's own Schema. */
const statusesOf = (scene: string): ReadonlyArray<BudgetStatus> => Schema.decodeUnknownSync(Schema.Array(BudgetStatus))(outputOf(scene, 'budgets.status'))

/** The error a scene's read fails with, as the island reports it in its alert. */
const errorOf = (scene: string): string => {
  const found = scenes.scenes.find(each => each.id === scene)?.fixtures.find(each => each.operation === 'budgets.list')
  assert.isDefined(found, `scene ${scene} answers budgets.list`)
  assert.isFalse(found.reply.ok, `budgets.list fails in scene ${scene}`)
  return found.reply.error
}

const loaded = (scene: string) => BudgetsMessage.Loaded({ entries: [...entriesOf(scene)], statuses: [...statusesOf(scene)] })

const addBudget = HtmlLocator.role('button', { name: 'Add a budget' })

describe('Budgets on Effect UI', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(declared, [
      'budgets-empty empty desktop',
      'budgets-loading loading desktop',
      'budgets-error error desktop',
      'budgets-populated populated desktop',
      'budgets-phone phone phone',
    ])
  })

  it.effect('scene: with no budget it offers Add a budget, which focuses the form under it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, loaded('budgets-empty'))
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
      s.resolve(LoadBudget, loaded('budgets-populated'))
        .expect(Locator.text('42000 tokens of 200000 tokens · 21% · day · forecast 51000 tokens'))
        .toExist()
        .expect(Locator.text('34 calls of 40 calls · 85% · total'))
        .toExist()
        .expect(Locator.text('$5.2000 of $5.0000 · 104% · month · 1 held'))
        .toExist()
        .expect(Locator.attr('data-state', 'exhausted'))
        .toExist()
        .click(Locator.attr('id', 'resume-monthly-spend'))
        // Resuming spends, so the row asks first: nothing is pending until the confirm is pressed.
        .expectNone()
        .expect(Locator.text('monthly-spend is exhausted: $5.2000 of $5.0000 (month)'))
        .toExist()
        .click(Locator.attr('id', 'resume-monthly-spend-confirm'))
        .expectExact(ResumeBudget.make({ id: 'monthly-spend' }))
        .emitted(BudgetsEvents.Changed())
        // Resumed: the run is no longer held, so the row drops its button and the scene's other two rows stay.
        .resolve(
          ResumeBudget,
          BudgetsMessage.Loaded({
            entries: [...entriesOf('budgets-populated')],
            statuses: statusesOf('budgets-populated').filter(status => status.held.length === 0),
          }),
        )
        .expect(Locator.attr('id', 'resume-monthly-spend'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a stored budget ships Remove, and a failed write shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, loaded('budgets-populated'))
        .click(Locator.attr('id', 'remove-agent-calls'))
        .expectExact(RemoveBudget.make({ id: 'agent-calls' }))
        .emitted(BudgetsEvents.Changed())
        .resolve(RemoveBudget, BudgetsMessage.Failed({ message: errorOf('budgets-error') }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText(errorOf('budgets-error'))
    }),
  )

  it.effect('scene: a read that fails leaves the panel in its off state, and the form still saves', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      // Every failure is the off state here: the island's own contract says a read it cannot make means no budget is loaded,
      // which the form under the line is what tells apart from a budget nobody has spent against yet.
      s.resolve(LoadBudget, BudgetsMessage.Off()).expect(Locator.text('No budgets yet.')).toExist().expect(Locator.attr('id', 'budget-save')).toExist()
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
        .resolve(SaveBudget, loaded('budgets-populated'))
      assert.strictEqual(s.model.available, 'on')
      s.send(BudgetsMessage.Refresh()).expectExact(LoadBudget)
      s.resolve(LoadBudget, loaded('budgets-empty'))
      assert.strictEqual(s.model.statuses.length, 0)
    }),
  )
})
