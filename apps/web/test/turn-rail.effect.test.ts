// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { PlaceCard, TurnRail, WatchTurns } from '../src/web/views/turn-rail-component.ts'

/** DSH's minimap (owner round 3, r3-img14): the cards, the filter and the arrows, without a browser. */

const turn = (id: string, kind: string, changed: boolean) => ({ elementId: id, title: `Ask ${id}`, preview: `Answer ${id}`, kind, changed, at: 0 })

describe('the turn rail', () => {
  it.effect('cards each turn, keeps the turns that changed files under the filter, and steps with its arrows', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnRail, {
        threadId: 't1',
        turns: [turn('a', 'Answered', false), turn('b', 'Edited files', true), turn('c', 'Ran commands', false)],
      })
      s.expectMount(WatchTurns({}))
      s.expectMount(PlaceCard({}))
      s.expect(Locator.attr('data-turn-mark', 'b')).toHaveAttribute('aria-label', 'Edited files: Ask b')
      s.expect(Locator.inside(Locator.attr('data-turn-mark', 'b'), Locator.attr('data-part', 'turn-card'))).toHaveText('Edited filesAsk bAnswer b')
      s.click(Locator.attr('data-part', 'turn-filter'))
      s.expect(Locator.attr('data-turn-mark', 'a')).toBeAbsent()
      s.expect(Locator.attr('data-turn-mark', 'b')).toExist()
      s.click(Locator.attr('data-part', 'turn-filter'))
      // No turn in view yet: ↑ goes to the last, ↓ to the first.
      s.click(Locator.attr('data-part', 'turn-previous')).emitted({ _tag: 'Pressed', elementId: 'c' })
      s.click(Locator.attr('data-part', 'turn-next')).emitted({ _tag: 'Pressed', elementId: 'a' })
    }),
  )
})
