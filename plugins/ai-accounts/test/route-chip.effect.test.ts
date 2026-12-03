// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Load, Message, RouteChipNoDeps } from '../src/ui/route-chip.ts'

/** The thread header's account and model (owner round 8). */
describe('the route chip', () => {
  it.effect('names the account and the model the thread runs on, its effort in the tip', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(
        Load,
        Message.Loaded({ thread: 't1', route: { model: 'anthropic/claude-opus-5-5', provider: 'anthropic', effort: 'medium', account: 'Claude Work' } }),
      )
      s.expect(Locator.attr('data-route-chip', 'anthropic/claude-opus-5-5')).toHaveText('Claude Work · claude-opus-5-5')
      s.expect(Locator.attr('data-route-chip', 'anthropic/claude-opus-5-5')).toHaveAttribute(
        'data-tip',
        'anthropic/claude-opus-5-5 · medium effort · account Claude Work',
      )
    }),
  )

  it.effect('names the model alone without a routed account', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: { model: 'scripted/default', provider: 'scripted', effort: null, account: null } }))
      s.expect(Locator.attr('data-route-chip', 'scripted/default')).toHaveAttribute('aria-label', 'Runs on scripted/default')
    }),
  )

  it.effect('draws nothing before the first answer', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: null }))
      s.expect(Locator.attr('data-route-chip', 'none')).toExist()
    }),
  )
})
