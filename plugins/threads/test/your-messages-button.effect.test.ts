// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { YourMessages, YourMessagesEvents } from '../src/ui/your-messages-button.ts'

/**
 * Your messages where it left the row above the message box (owner, 2026-12-27: the button "taking a whole row kinda annoys
 * me"): the list icon and how many messages it lists, in the message box's own row or in the margin left of it, opening the
 * same list, with the whole sentence as its spoken name and its tip.
 */

const button = Locator.attr('data-part', 'messages-open')
const seat = Locator.attr('data-beside')
const count = Locator.attr('data-messages-count', '')

const scene = (props: Partial<{ id: string; count: number; open: boolean; beside: boolean }> = {}) =>
  HtmlScene.make(YourMessages, { id: 'messages-open-p1', count: 332, open: false, beside: false, ...props })

describe('the Your messages button away from the row', () => {
  it.effect('says the list icon and its number, and the whole sentence is its name', () =>
    Effect.gen(function* () {
      const s = yield* scene()

      s.expect(button).toExist()
      s.expect(Locator.inside(button, count)).toHaveText('332')
      s.expect(button).toHaveAttribute('aria-label', 'Sent: your messages, 332')
      s.expect(button).toHaveAttribute('data-tip', 'What you wrote in this thread (G then M)')
      s.expect(button).toHaveAttribute('aria-haspopup', 'dialog')
      s.expect(button).toHaveAttribute('aria-expanded', 'false')
      s.expect(button).toHaveAttribute('type', 'button')
      // In the row, its seat takes no place of its own: the button is the row's item.
      s.expect(seat).toBeAbsent()
      // The count is one of the page's figures: mono, its digits on one width.
      s.expect(Locator.inside(button, count)).toHaveAttribute('data-messages-count', '')
      s.click(button).emitted(YourMessagesEvents.Pressed())
    }),
  )

  it.effect('presses the same way in every place, and the open list says so', () =>
    Effect.gen(function* () {
      const s = yield* scene({ open: true, count: 9 })
      s.expect(button).toHaveAttribute('aria-expanded', 'true')
      s.expect(button).toHaveAttribute('aria-label', 'Sent: your messages, 9')
      s.click(button).emitted(YourMessagesEvents.Pressed())
      s.props(current => ({ ...current, beside: true }))
      s.expect(seat).toHaveAttribute('data-beside', '')
      // Left of the box it is still the same control, with the same words.
      s.expect(button).toHaveAttribute('aria-label', 'Sent: your messages, 9')
      s.expect(Locator.inside(button, count)).toHaveText('9')
      s.click(button).emitted(YourMessagesEvents.Pressed())
    }),
  )

  it.effect('says one digit where the thread holds one, and the next draw says three', () =>
    Effect.gen(function* () {
      const s = yield* scene({ count: 3 })
      s.expect(Locator.inside(button, count)).toHaveText('3')
      s.expect(button).toHaveAttribute('aria-label', 'Sent: your messages, 3')
      s.props(current => ({ ...current, count: 312 }))
      s.expect(Locator.inside(button, count)).toHaveText('312')
      s.expect(button).toHaveAttribute('aria-label', 'Sent: your messages, 312')
    }),
  )

  it.effect('is named once, as the button the keyboard reaches, by the id the list hangs from', () =>
    Effect.gen(function* () {
      const s = yield* scene({ open: false })
      s.expect(HtmlLocator.role('button', { name: 'Sent: your messages, 332' })).toHaveAttribute('id', 'messages-open-p1')
      s.expect(HtmlLocator.role('button', { name: 'Sent: your messages, 332' })).toHaveCount(1)
    }),
  )
})
