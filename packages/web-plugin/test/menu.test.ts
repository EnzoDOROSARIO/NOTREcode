// @vitest-environment happy-dom
import { type View } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { Effect } from 'effect'
import { Menu } from '../src/menu.ts'

/**
 * The shared menu wrapper: a menu opened from an island's own state takes the focus (so arrows, Enter and Escape work),
 * answers the shortcut keys its rows show before the kit's typeahead, and gives the focus back to its trigger on close.
 */

const TestMessage = Schema.Struct({ open: Schema.Boolean, picked: Schema.String, rowPresses: Schema.Number })
const TestEvents = Schema.Union([
  Schema.TaggedStruct('Picked', { value: Schema.String }),
  Schema.TaggedStruct('Closed', {}),
  Schema.TaggedStruct('PressedRow', {}),
])
type TestEvent = typeof TestEvents.Type

const MenuHost = Html.component({ name: 'MenuHost', model: TestMessage, message: TestEvents }).make({
  init: () => ({ open: true, picked: '', rowPresses: 0 }),
  update: ($, event: TestEvent) => {
    if (event._tag === 'PressedRow') return $.set({ ...$.model, rowPresses: $.model.rowPresses + 1 })
    return event._tag === 'Picked' ? $.set({ ...$.model, picked: event.value, open: false }) : $.set({ ...$.model, open: false })
  },
  view: (h, model): View.Content<TestEvent> =>
    h.div.children(
      h.button.attr('id', 'menu-trigger').attr('type', 'button').children('Open'),
      h.input.attr('id', 'note-field').attr('type', 'text'),
      h.button.attr('id', 'row').attr('type', 'button').on('click', { _tag: 'PressedRow' }).children(String(model.rowPresses)),
      model.open
        ? Menu(h, {
            key: 'menu',
            shortcuts: { p: 'pin', e: 'done' },
            props: {
              open: true,
              id: 'test-menu',
              triggerId: 'menu-trigger',
              items: [
                { value: 'pin', label: 'Pin thread' },
                { value: 'done', label: 'Done' },
              ],
              side: 'bottom',
              align: 'start',
              topLayer: false,
            },
            onEmit: {
              Picked: ({ value }: { readonly value: string }): TestEvent => ({ _tag: 'Picked', value }),
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined,
              RequestedOpen: () => undefined,
              // A focus change to another field is the menu's to watch, not its to close: keep it open for that case.
              RequestedClose: ({ reason }: { readonly reason: string }): TestEvent | undefined => (reason === 'focus-out' ? undefined : { _tag: 'Closed' }),
            },
            view: menu =>
              menu
                .positioner(h.div)
                .children(
                  menu
                    .popup(h.div)
                    .children(
                      menu.item({ element: h.div, value: 'pin' }).children('Pin thread'),
                      menu.item({ element: h.div, value: 'done' }).children('Done'),
                    ),
                ),
          })
        : h.p.attr('id', 'picked').children(model.picked),
    ),
})

const waitFor = (holds: () => boolean): Effect.Effect<void> =>
  Effect.callback<void>(resume => {
    let frame = 0
    const tick = () => {
      if (holds()) {
        resume(Effect.void)
        return
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return Effect.sync(() => cancelAnimationFrame(frame))
  })

/** Runs `count` animation frames, as the menu's focus watch does while a menu opens. */
const runFrames = (count: number) =>
  Effect.forEach(
    Array.from({ length: count }),
    () =>
      Effect.callback<void>(resume => {
        const frame = requestAnimationFrame(() => resume(Effect.void))
        return Effect.sync(() => cancelAnimationFrame(frame))
      }),
    { discard: true },
  )

/** Draws the host with its menu open and holding the focus. */
const openMenu = Effect.gen(function* () {
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const created = document.createElement('div')
      document.body.append(created)
      return created
    }),
    created => Effect.sync(() => created.remove()),
  )
  yield* BrowserHost.mountEffect(MenuHost, {}, element, { head: false })
  yield* waitFor(() => {
    const popup = document.querySelector('[data-menu-popup]')
    return popup !== null && document.activeElement !== null && popup.contains(document.activeElement)
  })
})

/** One press on the row beside the menu, as the browser reports it: the pointer going down, then the click. */
const pressRow = (pointerType: 'touch' | 'mouse') => {
  const row = document.querySelector('#row')
  row?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerType }))
  row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}
const rowPresses = () => document.querySelector('#row')?.textContent
const menuClosed = () => document.querySelector('#picked') !== null

describe('the shared menu wrapper', () => {
  it.effect('focuses the menu on open, answers its shortcut keys, and gives the focus back to the trigger on close', () =>
    Effect.gen(function* () {
      yield* openMenu
      const popup = document.querySelector('[data-menu-popup]')
      assert.isNotNull(popup, 'the menu popup drew')
      assert.isTrue(document.activeElement === popup || popup?.contains(document.activeElement) === true, 'the menu holds the focus')
      const event = new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true })
      document.activeElement?.dispatchEvent(event)
      assert.isTrue(event.defaultPrevented, 'the shortcut key cancels the browser default')
      yield* waitFor(() => document.querySelector('#picked')?.textContent === 'pin')
      yield* waitFor(() => document.activeElement?.id === 'menu-trigger')
      assert.strictEqual(document.activeElement?.id, 'menu-trigger', 'the focus goes back to the trigger')
    }).pipe(Effect.scoped),
  )

  // A phone's ⋯ menu lies over the rows: the press that closed it also opened the row under the finger.
  it.effect('a finger’s press outside only closes the menu, and the next press reaches the row', () =>
    Effect.gen(function* () {
      yield* openMenu
      pressRow('touch')
      yield* waitFor(menuClosed)
      assert.strictEqual(rowPresses(), '0', 'the press that closed the menu did not press the row')
      pressRow('touch')
      yield* waitFor(() => rowPresses() === '1')
    }).pipe(Effect.scoped),
  )

  // A row whose pick focuses its panel at once must keep it: the menu's focus watch only guards a fresh open.
  it.effect('leaves another field focused while the menu is open and after it closes', () =>
    Effect.gen(function* () {
      yield* openMenu
      const field = document.querySelector<HTMLInputElement>('#note-field')
      assert.isNotNull(field, 'the field outside the menu drew')
      field.focus()
      assert.strictEqual(document.activeElement, field, 'the field chose the focus')
      yield* runFrames(5)
      assert.strictEqual(document.activeElement, field, 'the open menu did not take the focus back')
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }))
      yield* waitFor(menuClosed)
      yield* runFrames(5)
      assert.strictEqual(document.activeElement, field, 'closing the menu left the chosen field alone')
    }).pipe(Effect.scoped),
  )

  it.effect('takes the focus back from its trigger while freshly open', () =>
    Effect.gen(function* () {
      yield* openMenu
      const trigger = document.querySelector<HTMLElement>('#menu-trigger')
      assert.isNotNull(trigger, 'the trigger drew')
      const popup = document.querySelector('[data-menu-popup]')
      assert.isNotNull(popup, 'the popup drew')
      trigger.focus()
      yield* waitFor(() => popup !== null && document.activeElement !== null && popup.contains(document.activeElement))
      assert.isTrue(popup !== null && popup.contains(document.activeElement), 'focus on the trigger goes back into the popup')
    }).pipe(Effect.scoped),
  )

  it.effect('a mouse press outside closes the menu and still presses what it points at', () =>
    Effect.gen(function* () {
      yield* openMenu
      pressRow('mouse')
      yield* waitFor(menuClosed)
      yield* waitFor(() => rowPresses() === '1')
    }).pipe(Effect.scoped),
  )
})
