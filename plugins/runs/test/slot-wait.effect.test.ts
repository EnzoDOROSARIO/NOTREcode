// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { type SlotPlace, SlotWords } from '../src/slot-place.ts'
import { MarkFirst, OpenLimit, SlotWait, SlotWaitMessage } from '../src/ui/slot-wait-component.ts'

/**
 * A turn in line for a slot, where its thread shows it (orchestrator, 2026-12-24): what is happening comes before the
 * place, and a press says why the turn waits and what a person can do about it.
 */

const place = (seed: Partial<SlotPlace> = {}): SlotPlace => ({ at: 6, of: 6, working: 1, limit: 1, first: false, ...seed })

/** The kit's Popover is a child a scene does not run: its press on the line is the open it asks for. */
const pressed = PopoverEvents.RequestedOpen({ triggerId: 'wait', reason: 'trigger-press' })

const part = (name: string) => Locator.attr('data-slot-wait', name)

const opened = (seed: Partial<SlotPlace> = {}, variant: 'line' | 'header' = 'line') =>
  HtmlScene.make(SlotWait, { variant, id: 'wait', threadId: 'thread-1', place: place(seed) })

describe('the words of a turn in line', () => {
  it('say that it waits, then how many are ahead and how many slots are taken', () => {
    assert.strictEqual(SlotWords.sentence(place()), 'Waiting to start: 5 ahead, 1 of 1 slot taken')
    assert.strictEqual(SlotWords.sentence(place({ at: 1 })), 'Waiting to start: next, 1 of 1 slot taken')
    assert.strictEqual(SlotWords.sentence(place({ working: 3 })), 'Waiting to start: 5 ahead, 3 slots taken, limit 1', 'a person never waits, so more can work')
    const { limit: _, ...unlimited } = place({ working: 20 })
    assert.strictEqual(SlotWords.sentence(unlimited), 'Waiting to start: 5 ahead, 20 slots taken', 'a server without a limit names none')
    assert.deepStrictEqual([SlotWords.short(place()), SlotWords.short(place({ at: 1 }))], ['5 ahead', 'Next'])
  })
})

describe('why this turn waits', () => {
  it.effect('the line says the whole sentence, the header its short form, both under the same name', () =>
    Effect.gen(function* () {
      const sentence = 'Waiting to start: 5 ahead, 1 of 1 slot taken'
      const line = yield* opened()
      line.expect(part('line')).toHaveText(sentence)
      line.expect(part('line')).toHaveAttribute('aria-label', sentence)
      line.expect(part('why')).toBeAbsent()
      const header = yield* opened({}, 'header')
      header.expect(part('header')).toHaveText('5 ahead')
      header.expect(part('header')).toHaveAttribute('aria-label', sentence)
    }),
  )

  it.effect('a press gives the reason; going first is set for this thread, and can be taken back', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.childEmit(Popover, 'slot-wait', pressed)
      s.expect(
        Locator.inside(
          part('why'),
          Locator.text('A turn takes a slot while it runs or waits for an approval. At most 1 at once here (setting: Max running turns).', { exact: true }),
        ),
      ).toExist()
      s.expect(Locator.inside(part('why'), Locator.text('5 turns start before this one. It starts by itself when its place comes.', { exact: true }))).toExist()
      s.expect(part('first')).toHaveText('Let this thread go first')
      s.click(part('first'))
        .expectExact(MarkFirst.make({ threadId: 'thread-1', first: true }))
        .resolve(MarkFirst, SlotWaitMessage.Marked({ first: true }))
      s.expect(part('first')).toHaveText('Stop going first')
      s.click(part('first'))
        .expectExact(MarkFirst.make({ threadId: 'thread-1', first: false }))
        .resolve(MarkFirst, SlotWaitMessage.Marked({ first: false }))
      s.expect(part('first')).toHaveText('Let this thread go first')
    }),
  )

  it.effect('a server without a limit says how many slots are taken', () =>
    Effect.gen(function* () {
      const { limit: _, ...unlimited } = place({ working: 20 })
      const s = yield* HtmlScene.make(SlotWait, { variant: 'line', id: 'wait', threadId: 'thread-1', place: unlimited })
      s.childEmit(Popover, 'slot-wait', pressed)
      const why = 'A turn takes a slot while it runs or waits for an approval. 20 are taken now (setting: Max running turns).'
      s.expect(Locator.inside(part('why'), Locator.text(why, { exact: true }))).toExist()
    }),
  )

  it.effect('a refused mark keeps the explanation open with the reason', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.childEmit(Popover, 'slot-wait', pressed)
      s.click(part('first')).resolve(MarkFirst, SlotWaitMessage.Failed({ message: 'the configuration could not be written' }))
      s.expect(Locator.attr('role', 'alert')).toHaveText('the configuration could not be written')
      s.expect(part('first')).toHaveText('Let this thread go first')
    }),
  )

  it.effect('changing the limit opens its setting and closes the explanation', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.childEmit(Popover, 'slot-wait', pressed)
      s.click(part('limit')).expectExact(OpenLimit.make()).resolve(OpenLimit, SlotWaitMessage.Opened())
      s.expect(part('why')).toBeAbsent()
    }),
  )

  it.effect('two panels open their explanations apart', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one.childEmit(Popover, 'slot-wait', pressed)
      one.expect(part('why')).toExist()
      two.expect(part('why')).toBeAbsent()
    }),
  )
})
