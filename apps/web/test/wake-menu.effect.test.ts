// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { WakeMenu, WakeMenuEvents, WakeMenuMessage } from '../src/web/views/wake-menu-component.ts'
import { type WakeMenuFacts, wakeMenuChannels } from '../src/web/views/wake-menu-facts.ts'

/**
 * "Wake me when…" as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.4): the menu the thread panel
 * publishes on the tab's channel, drawn, and what the person chose reported back. Each case uses a panel of its own.
 */

const facts = (seed: Partial<WakeMenuFacts> = {}): WakeMenuFacts => ({
  scope: '',
  threadId: 't1',
  runId: 'run-1',
  runActive: true,
  open: false,
  wakes: [],
  pr: '',
  busy: false,
  error: '',
  ...seed,
})

const opened = (panel: string, seed: Partial<WakeMenuFacts> = {}) =>
  Effect.gen(function* () {
    wakeMenuChannels.of(panel).publish(facts(seed))
    return yield* HtmlScene.make(WakeMenu, { panel })
  })

describe('the wake menu draws the menu the thread panel publishes', () => {
  it.effect('the button asks to open the menu, and an open menu offers the timers, this run and a merged PR', () =>
    Effect.gen(function* () {
      const s = yield* opened('wk-open')
      s.expect(Locator.attr('id', 'wake-menu')).toBeAbsent()
      s.click(Locator.attr('id', 'wake-button')).emitted(WakeMenuEvents.Toggled({ threadId: 't1' }))
      s.subscription('facts', WakeMenuMessage.Received({ facts: facts({ open: true }) }))
      s.expect(Locator.attr('id', 'wake-button')).toHaveAttribute('aria-expanded', 'true')
      s.click(Locator.attr('id', 'wake-30m')).emitted(WakeMenuEvents.Chose({ choice: { on: 'timer', target: '30m' } }))
      s.click(Locator.attr('id', 'wake-run')).emitted(WakeMenuEvents.Chose({ choice: { on: 'run', target: 'run-1' } }))
      s.expect(Locator.attr('id', 'wake-pr-merged')).toHaveAttribute('disabled', '')
      s.type(Locator.attr('id', 'wake-pr'), 'acme/app#12').emitted(WakeMenuEvents.TypedPr({ value: 'acme/app#12' }))
      s.click(Locator.attr('id', 'wake-pr-merged')).emitted(WakeMenuEvents.Chose({ choice: { on: 'pr', target: 'acme/app#12', event: 'merged' } }))
    }),
  )

  it.effect('the scheduled wakes cancel one by one, and a finished run offers no run wake, under another tab’s ids', () =>
    Effect.gen(function* () {
      const s = yield* opened('wk-other', { scope: 'wk-other', open: true, runActive: false, wakes: [{ id: 'trg-1', summary: 'in 30 minutes' }] })
      s.expect(Locator.attr('id', 'wake-run--wk-other')).toBeAbsent()
      s.expect(Locator.attr('id', 'wake-button--wk-other')).toHaveAttribute('data-count', '1')
      s.click(Locator.attr('title', 'Cancel: in 30 minutes')).emitted(WakeMenuEvents.Cancelled({ id: 'trg-1' }))
    }),
  )

  it.effect('Escape on the button closes the open menu while its choices wait on the wakes list', () =>
    Effect.gen(function* () {
      const s = yield* opened('wk-escape', { open: true, busy: true })
      s.expect(Locator.attr('id', 'wake-30m')).toHaveAttribute('disabled', '')
      s.keydown(Locator.attr('id', 'wake-button'), 'Escape').emitted(WakeMenuEvents.Closed())
    }),
  )

  it.effect('no thread, no menu', () =>
    Effect.gen(function* () {
      const s = yield* opened('wk-none', { threadId: '' })
      s.expect(Locator.attr('id', 'wake-button')).toBeAbsent()
    }),
  )
})
