// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { BudgetEntry, BudgetStatus } from '../src/contracts.ts'
import { Effect, Schema } from 'effect'
import { AskResume, BudgetsMessage, BudgetsNoDeps, ResumeBudget, ResumeHeldRun } from '../src/ui/budgets.ts'

/**
 * The held runs of Settings › Budgets (`plans/17-verification-debt.md` row W8): a budget pause or refusal leaves a run
 * waiting for a person, and this panel is where they see it and continue it. Every resume — one run, or all the runs a
 * budget holds — asks first, because continuing spends against a budget that is probably still exhausted, and says what
 * it did inline.
 *
 * The statuses here are the operations' own outputs, decoded through `budgets.status`'s Schema: two runs held by
 * `monthly-spend` (one paused, one refused) and one by `daily-tokens`, so a case can tell one budget's held runs from
 * another's.
 *
 * The sizes are the ones the panel draws: `$5.20 of $5.00` is `costMicros` at 5 200 000 of 5 000 000.
 */

const now = 1_766_000_000_000
const day = 86_400_000

const status = (input: {
  readonly id: string
  readonly metric: BudgetStatus['metric']
  readonly window: BudgetStatus['window']
  readonly spent: number
  readonly limit: number
  readonly state: BudgetStatus['state']
  readonly held: BudgetStatus['held']
}): Schema.Codec.Encoded<typeof BudgetStatus> => ({
  id: input.id,
  scope: 'installation',
  subject: null,
  metric: input.metric,
  window: input.window,
  spent: input.spent,
  limit: input.limit,
  remaining: Math.max(0, input.limit - input.spent),
  percent: Math.min(999, Math.floor((input.spent / input.limit) * 100)),
  state: input.state,
  windowStart: now - day,
  windowEnd: input.window === 'total' ? null : now + day,
  forecast: null,
  until: null,
  windows: null,
  overrides: 0,
  held: input.held,
})

const statuses = Schema.decodeUnknownSync(Schema.Array(BudgetStatus))([
  status({
    id: 'monthly-spend',
    metric: 'costMicros',
    window: 'month',
    spent: 5_200_000,
    limit: 5_000_000,
    state: 'exhausted',
    held: [
      { runId: 'run-parked', mode: 'paused', reason: 'the budget is exhausted', at: now - 120_000 },
      { runId: 'run-refused', mode: 'refused', reason: 'the call over the limit was refused', at: now - 60_000 },
    ],
  }),
  status({
    id: 'daily-tokens',
    metric: 'tokens',
    window: 'day',
    spent: 42_000,
    limit: 200_000,
    state: 'ok',
    held: [{ runId: 'run-blocked', mode: 'paused', reason: 'the budget is exhausted', at: now - 30_000 }],
  }),
])

const entries = Schema.decodeUnknownSync(Schema.Array(BudgetEntry))([
  { budget: { id: 'monthly-spend', scope: 'installation', metric: 'costMicros', window: 'month', limit: 5_000_000 }, source: 'config' },
  { budget: { id: 'daily-tokens', scope: 'installation', metric: 'tokens', window: 'day', limit: 200_000 }, source: 'config' },
])

const read = (each: ReadonlyArray<BudgetStatus>) => BudgetsMessage.Read({ entries: [...entries], statuses: [...each] })

const loaded = (each: ReadonlyArray<BudgetStatus>, note?: string) =>
  BudgetsMessage.Loaded({ entries: [...entries], statuses: [...each], ...(note === undefined ? {} : { note }) })

/** The confirm a whole-budget resume puts in the page: the budget, its spend, and that the next call is checked again. */
const budgetConfirm = 'Resume 2 held runs? Spend per month (monthly-spend) is exhausted: $5.20 of $5.00 this month. Their next call is checked again.'

/** The question one held run's resume asks in the page dialog. */
const runConfirm = 'Resume run run-parked? Spend per month (monthly-spend) is exhausted: $5.20 of $5.00 this month. Its next call is checked again.'

describe('Settings › Budgets: holding and resuming runs', () => {
  it('decodes the fixtures the panel draws: three held runs, two of them one budget’s', () => {
    assert.strictEqual(statuses.length, 2)
    assert.deepStrictEqual(
      statuses.flatMap(each => each.held.map(run => `${each.id} ${run.runId} ${run.mode}`)),
      ['monthly-spend run-parked paused', 'monthly-spend run-refused refused', 'daily-tokens run-blocked paused'],
    )
  })

  it.effect('scene: every held run is a row of its own, under the budget that holds it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.subscription('budgets', read(statuses))
        .expect(Locator.attr('data-run'))
        .toHaveCount(3)
        .expect(Locator.text('run-parked · paused'))
        .toExist()
        .expect(Locator.text('the call over the limit was refused'))
        .toExist()
        .expect(Locator.attr('id', 'resume-run-run-blocked'))
        .toExist()
        .expect(Locator.attr('id', 'resume-monthly-spend'))
        .toExist()
    }),
  )

  it.effect('scene: resuming one held run asks first, then resumes that run alone', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.subscription('budgets', read(statuses))
        .click(Locator.attr('id', 'resume-run-run-parked'))
        // Asked a person in the page dialog: nothing was invoked, so nothing spent.
        .expectExact(AskResume.make({ id: 'monthly-spend', runId: 'run-parked', mode: 'paused', question: runConfirm }))
        .resolve(AskResume, BudgetsMessage.ResumeConfirmed({ id: 'monthly-spend', runId: 'run-parked', mode: 'paused' }))
        .expectExact(ResumeHeldRun.make({ id: 'monthly-spend', runId: 'run-parked', mode: 'paused' }))
        .resolve(ResumeHeldRun, loaded(statuses, 'run-parked resumed — its next call is checked against monthly-spend again.'))
        .expect(HtmlLocator.role('status'))
        .toHaveText('run-parked resumed — its next call is checked against monthly-spend again.')
    }),
  )

  it.effect('scene: a refused run retries the call that was refused, not resumes the run', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.subscription('budgets', read(statuses))
        .click(Locator.attr('id', 'resume-run-run-refused'))
        .resolve(AskResume, BudgetsMessage.ResumeConfirmed({ id: 'monthly-spend', runId: 'run-refused', mode: 'refused' }))
        .expectExact(ResumeHeldRun.make({ id: 'monthly-spend', runId: 'run-refused', mode: 'refused' }))
        .resolve(ResumeHeldRun, loaded(statuses, 'run-refused retried — its next call is checked against monthly-spend again.'))
        .expect(HtmlLocator.role('status'))
        .toHaveText('run-refused retried — its next call is checked against monthly-spend again.')
    }),
  )

  it.effect('scene: resuming all the runs a budget holds asks first, names its spend, and reports how many it resumed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.subscription('budgets', read(statuses))
        .click(Locator.attr('id', 'resume-monthly-spend'))
        .expectExact(AskResume.make({ id: 'monthly-spend', runId: null, mode: null, question: budgetConfirm }))
        .resolve(AskResume, BudgetsMessage.ResumeConfirmed({ id: 'monthly-spend', runId: null, mode: null }))
        .expectExact(ResumeBudget.make({ id: 'monthly-spend' }))
        .resolve(
          ResumeBudget,
          loaded(
            statuses.filter(each => each.id !== 'monthly-spend'),
            '2 resumed: run-parked, run-refused',
          ),
        )
        .expect(HtmlLocator.role('status'))
        .toHaveText('2 resumed: run-parked, run-refused')
        // Both runs left the list; the other budget's held run is still there.
        .expect(Locator.attr('data-run'))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a cancel closes the confirm and spends nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BudgetsNoDeps, {})
      s.subscription('budgets', read(statuses))
        .click(Locator.attr('id', 'resume-monthly-spend'))
        .resolve(AskResume, BudgetsMessage.ResumeCancelled())
        .expectNone()
        .expect(Locator.attr('id', 'resume-monthly-spend'))
        .toExist()
    }),
  )
})
