// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Subscription } from '@effect/ui'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { GoalChipMessage, GoalChipNoDeps, type GoalRow, ToggleGoal } from '../src/web/views/goal-chip-component.ts'
import { type ThreadHeaderFacts, threadHeaderChannels } from '../src/web/views/thread-header-facts.ts'

/**
 * The thread's goal row (DSH's Ongoing Goal, above the composer) as an Effect UI component: it watches the thread's goal itself (`goals.watch`) and
 * pauses or resumes it (`goals.pause`, `goals.resume`); the thread comes down the tab's header channel. Each case uses
 * a panel of its own, as two tabs do.
 */

const facts = (seed: Partial<ThreadHeaderFacts> = {}): ThreadHeaderFacts => ({ scope: '', threadId: 't1', runId: '', runActive: false, ...seed })

const goal = (seed: Partial<GoalRow> = {}): GoalRow => ({
  id: 'g1',
  objective: 'Ship the release notes',
  phase: 'paused',
  rounds: 4,
  maxRounds: 5,
  reason: null,
  ...seed,
})

const chip = Locator.attr('id', 'goal-chip')
const action = Locator.attr('id', 'goal-action')

const opened = (panel: string, seed: Partial<ThreadHeaderFacts> = {}) =>
  Effect.gen(function* () {
    threadHeaderChannels.of(panel).publish(facts(seed))
    return yield* HtmlScene.make(GoalChipNoDeps, { panel })
  })

describe('the goal chip', () => {
  it.effect('draws nothing but its hidden anchor until the thread has a goal', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-none')
      s.expect(chip).toHaveAttribute('hidden')
      s.expect(action).toBeAbsent()
      assert.deepStrictEqual(s.subscriptions, ['facts', Subscription.keyOf('goal', 't1')])
    }),
  )

  it.effect('a new thread watches nothing', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-new', { threadId: '' })
      assert.deepStrictEqual(s.subscriptions, ['facts'])
    }),
  )

  it.effect('a paused goal shows its rounds and phase, and Resume answers with the goal it became', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-paused')
      s.subscription(Subscription.keyOf('goal', 't1'), GoalChipMessage.Watched({ goal: goal() }))
      s.expect(chip).toHaveAttribute('data-phase', 'paused')
      s.expect(chip).toHaveText(/Goal paused.*4\/5/u)
      s.expect(chip).toHaveAttribute('data-tip', 'Ship the release notes')
      s.expect(action).toHaveText('Resume goal')
      s.expect(action).toHaveAttribute('data-tip', 'resume the goal')
      s.click(action).expectHas(ToggleGoal.make({ id: 'g1', pause: false }))
      s.expect(action).toBeDisabled()
      s.resolve(ToggleGoal, GoalChipMessage.Answered({ goal: goal({ phase: 'complete', rounds: 5 }) }))
      s.expect(chip).toHaveAttribute('data-phase', 'complete')
      s.expect(chip).toHaveText(/5\/5/u)
      // A complete goal has no action.
      s.expect(action).toBeAbsent()
    }),
  )

  it.effect('an active goal pauses; a failure keeps the goal and says why in its title', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-active')
      s.subscription(Subscription.keyOf('goal', 't1'), GoalChipMessage.Watched({ goal: goal({ phase: 'active', rounds: 1 }) }))
      s.expect(action).toHaveText('Pause goal')
      s.click(action).expectHas(ToggleGoal.make({ id: 'g1', pause: true }))
      s.resolve(ToggleGoal, GoalChipMessage.Failed({ message: 'The kernel is gone.' }))
      s.expect(action).toBeDisabled(false)
      s.expect(chip).toHaveAttribute('data-tip', 'Ship the release notes\nThe kernel is gone.')
    }),
  )

  it.effect('a blocked goal names why on hover and offers no action', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-blocked')
      s.subscription(
        Subscription.keyOf('goal', 't1'),
        GoalChipMessage.Watched({ goal: goal({ phase: 'blocked', reason: { code: 'rounds', message: 'out of rounds' } }) }),
      )
      s.expect(chip).toHaveAttribute('data-phase', 'blocked')
      s.expect(chip).toHaveAttribute('data-tip', 'Ship the release notes — rounds: out of rounds')
      s.expect(action).toBeAbsent()
    }),
  )

  it.effect('another thread in the tab drops the goal and watches that thread', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-switch')
      s.subscription(Subscription.keyOf('goal', 't1'), GoalChipMessage.Watched({ goal: goal() }))
      s.subscription('facts', GoalChipMessage.Received({ facts: facts({ threadId: 't2' }) }))
      s.expect(chip).toHaveAttribute('hidden')
      assert.deepStrictEqual(s.subscriptions, ['facts', Subscription.keyOf('goal', 't2')])
    }),
  )

  it.effect('another tab draws its own ids', () =>
    Effect.gen(function* () {
      const s = yield* opened('g-other', { scope: 'g-other' })
      s.subscription(Subscription.keyOf('goal', 't1'), GoalChipMessage.Watched({ goal: goal({ phase: 'active' }) }))
      s.expect(Locator.attr('id', 'goal-chip--g-other')).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Pause goal' })).toHaveAttribute('id', 'goal-action--g-other')
      s.expect(chip).toBeAbsent()
    }),
  )
})
