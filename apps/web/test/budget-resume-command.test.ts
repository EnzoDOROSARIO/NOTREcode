// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { BudgetStatus } from '@maocode/budgets/contracts'
import { Effect, Schema } from 'effect'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import { WebItems } from '../src/web/ui-control/snapshot.ts'
import { resumedNote, resumedRunNote } from '../src/web/views/budget-notes.ts'
import { AskResume, BudgetsEvents, BudgetsMessage, BudgetsNoDeps, LoadBudget, ResumeBudget } from '../src/web/views/budgets-component.ts'
import { loadShellActions } from '../src/web/views/palette.ts'
import { bootModel } from './fixtures/shell-root.ts'

/**
 * Resuming a held run is one action, said one way (`plans/work/night-review-2026-11-30.md` row 38). Budget resume used
 * to exist twice: the palette invoked `budgets.resume` with no confirm and reported its own "N resumed", while Settings ›
 * Budgets asked first and said what came of every run it released or could not continue. Settings › Budgets now holds the
 * one note formatter both surfaces use, and the per-run resume/retry — which the palette never had — is the page command
 * `page.budget.resumerun`, with the run, its budget and the mode the island's button names.
 *
 * The command stays human-only: continuing a run spends against a budget that is probably still exhausted, and the confirm
 * that says so is a person's answer, never an agent's.
 */

const now = 1_766_000_000_000
const day = 86_400_000

const status = Schema.decodeUnknownSync(BudgetStatus)({
  id: 'monthly-spend',
  scope: 'installation',
  subject: null,
  metric: 'costMicros',
  window: 'month',
  spent: 5_200_000,
  limit: 5_000_000,
  remaining: 0,
  percent: 104,
  state: 'exhausted',
  windowStart: now - day,
  windowEnd: now + day,
  forecast: null,
  overrides: 0,
  held: [
    { runId: 'run-parked', mode: 'paused', reason: 'the budget is exhausted', at: now - 120_000 },
    { runId: 'run-refused', mode: 'refused', reason: 'the call over the limit was refused', at: now - 60_000 },
  ],
})

/** Everything a whole-budget resume reports: two continued, one released, one it could not continue. */
const outcome = {
  resumed: ['run-parked', 'run-refused'],
  released: ['run-stale'],
  failed: [{ runId: 'run-stuck', error: 'the budget refused it again' }],
} as const

const actions = (await Effect.runPromise(loadShellActions))()
const declared = WebCommands.of(actions)
const byId = new Map(declared.map(command => [command.id, command]))

describe('page.budget.resumerun: one held run, one command', () => {
  it('is a declared human command over the run a budget holds, with the run, its budget and its mode', () => {
    const command = byId.get(WebCommands.id('budget.resumerun'))
    assert.isDefined(command, 'page.budget.resumerun is a command of this page')
    assert.equal(command?.authority, 'human', 'resuming spends, so a person answers the confirm')
    assert.deepEqual(command?.affects, [`items.${WebItems.runs}`])

    const action = actions.find(candidate => candidate.name === 'budget.resumerun')
    assert.isDefined(action)
    assert.isFalse(action?.webmcpLocal ?? true, 'never an agent tool: the confirm is the person’s')
    assert.deepEqual(
      action?.run({ m: ShellMessage, model: bootModel(), correlationId: '', input: { budgetId: 'monthly-spend', runId: 'run-parked', mode: 'paused' } }),
      [ShellMessage.PaletteRan({ action: { _tag: 'ResumeRun', budgetId: 'monthly-spend', runId: 'run-parked', mode: 'paused' } })],
    )
    // The mode is the island's two answers, not free text: a typo is refused before anything spends.
    const refused = action?.run({
      m: ShellMessage,
      model: bootModel(),
      correlationId: '',
      input: { budgetId: 'monthly-spend', runId: 'run-parked', mode: 'resume' },
    })
    assert.isString(refused)
  })

  it('keeps the runs a budget itself holds on the budget-wide command, which needs no run', () => {
    const command = byId.get(WebCommands.id('budget.resume'))
    assert.isDefined(command)
    assert.equal(command?.authority, 'human')
    const action = actions.find(candidate => candidate.name === 'budget.resume')
    assert.deepEqual(action?.run({ m: ShellMessage, model: bootModel(), correlationId: '', input: { budgetId: 'monthly-spend' } }), [
      ShellMessage.PaletteRan({ action: { _tag: 'ResumeBudget', budgetId: 'monthly-spend' } }),
    ])
  })
})

describe('one resume, one note', () => {
  it('says what a whole-budget resume did, for every part of its outcome', () => {
    assert.equal(
      resumedNote(outcome),
      '2 resumed: run-parked, run-refused · 1 released, no longer held: run-stale · run-stuck could not resume — the budget refused it again',
    )
    // The words `test/budgets-resume.effect.test.ts` has always read off the panel, from the one formatter.
    assert.equal(resumedNote({ resumed: ['run-parked', 'run-refused'], released: [], failed: [] }), '2 resumed: run-parked, run-refused')
    assert.equal(resumedNote({ resumed: [], released: [], failed: [] }), 'No run resumed.')
  })

  it('says what one run’s resume or retry did, in the mode that ran it', () => {
    assert.equal(
      resumedRunNote({ budgetId: 'monthly-spend', runId: 'run-parked', mode: 'paused' }),
      'run-parked resumed — its next call is checked against monthly-spend again.',
    )
    assert.equal(
      resumedRunNote({ budgetId: 'monthly-spend', runId: 'run-refused', mode: 'refused' }),
      'run-refused retried — its next call is checked against monthly-spend again.',
    )
  })

  it.effect('scene: Settings › Budgets shows that note, where the row that asked for it was', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.resolve(LoadBudget, BudgetsMessage.Loaded({ entries: [], statuses: [status] }))
        .click(Locator.attr('id', 'resume-monthly-spend'))
        .resolve(AskResume, BudgetsMessage.ResumeConfirmed({ id: 'monthly-spend', runId: null, mode: null }))
        .expectExact(ResumeBudget.make({ id: 'monthly-spend' }))
        .emitted(BudgetsEvents.Changed())
        .resolve(ResumeBudget, BudgetsMessage.Loaded({ entries: [], statuses: [], note: resumedNote(outcome) }))
        .expect(HtmlLocator.role('status'))
        .toHaveText(resumedNote(outcome))
    }),
  )
})
