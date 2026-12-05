// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { IslandParams } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { createRegistry, slotItemKey } from '../src/ui/body.ts'
import { LayoutMessage } from '../src/ui/model.ts'
import { FocusSelector } from '../src/ui/update.ts'
import { emptyDocument, labelBody, layoutHost } from './ui-host.ts'

/** `slots.test.ts` on the Effect UI layout part: the same slot budgets, drawn by the part's view in a scene. */

/** The thread header's budget as the shell declares it: five inline on a wide page, three on a phone. */
const header = { wide: 5, phone: 3, label: 'More thread actions' }

const testSlot = (
  name: string,
  item?: string,
  phone = false,
  ranks: ReadonlyArray<number> = [5, 1, 4, 2, 3],
  budget: { readonly wide: number; readonly phone: number; readonly label: string } | null = name === 'thread.header.actions' ? header : null,
) =>
  Effect.gen(function* () {
    const registry = createRegistry<IslandParams>()
    for (const rank of ranks) {
      registry.registerSlotItem({
        slot: name,
        id: `item-${rank}`,
        rank,
        before: rank === 4 ? ['item-3'] : [],
        body: () => Promise.resolve(labelBody(`${rank}`)),
      })
    }
    const keys = registry.slotItems(name).map(slotItemKey)
    yield* Effect.promise(() => Promise.all(keys.map(registry.load)))
    const overflowAfter = budget ?? undefined
    const slot = item === undefined ? { name, input: {}, overflowAfter } : { name, input: {}, item, overflowAfter }
    const { part, Host } = layoutHost({ registry, defaultDocument: emptyDocument }, { slot })
    const s = yield* HtmlScene.make(Host, {})
    return s.given({ ...part.layoutInit().model, loaded: keys, phone })
  })

const item = (rank: number) => Locator.attr('data-wb-slot-item', `item-${rank}`)
const overflow = Locator.attr('data-wb-slot-overflow')
const menu = Locator.attr('data-wb-slot-menu')

describe('slot item when', () => {
  // plugin-ui-kit S7: the layout reads `when` from the slot's input, so an item that holds no answer for it never loads.
  it.effect('leaves out an item whose when does not hold for the slot input, without loading its body', () =>
    Effect.gen(function* () {
      const registry = createRegistry<IslandParams>()
      let hiddenLoads = 0
      registry.registerSlotItem({ slot: 'plugin.row', id: 'item-1', when: [{ param: 'mode', equals: 'wide' }], body: () => Promise.resolve(labelBody('1')) })
      registry.registerSlotItem({
        slot: 'plugin.row',
        id: 'item-2',
        when: [{ param: 'threadId', not: '' }],
        body: () => {
          hiddenLoads += 1
          return Promise.resolve(labelBody('2'))
        },
      })
      const shownKey = slotItemKey({ slot: 'plugin.row', id: 'item-1' })
      yield* Effect.promise(() => registry.load(shownKey))
      const { part, Host } = layoutHost({ registry, defaultDocument: emptyDocument }, { slot: { name: 'plugin.row', input: { mode: 'wide' } } })
      const s = yield* HtmlScene.make(Host, {})
      s.given({ ...part.layoutInit().model, loaded: [shownKey] })
      s.expect(item(1)).toExist().expect(item(2)).toBeAbsent()
      assert.strictEqual(hiddenLoads, 0)
    }),
  )
})

describe('docked slot budgets', () => {
  // The thread header keeps three on a phone (five on a wide page, below).
  it.effect('keeps the first three ordered thread.header.actions items inline on a phone and lazily mounts the rest', () =>
    Effect.gen(function* () {
      const s = yield* testSlot('thread.header.actions', undefined, true)
      s.expect(item(1))
        .toExist()
        .expect(item(2))
        .toExist()
        .expect(item(4))
        .toExist()
        .expect(item(3))
        .toBeAbsent()
        .expect(item(5))
        .toBeAbsent()
        .click(overflow)
        .expect(item(3))
        .toExist()
        .expect(item(5))
        .toExist()
        .click(overflow)
        .resolve(FocusSelector, LayoutMessage.FocusedElement())
        .expect(item(5))
        .toBeAbsent()
    }),
  )

  // Owner round 9: the status bar's `⋯` folded the chips that draw nothing at rest (no update, nothing kept awake) and
  // opened on an empty menu. Every status item is drawn in the row, which wraps; an item with nothing to say takes no room.
  it.effect('draws every statusbar.items item in the row, with no overflow menu', () =>
    Effect.gen(function* () {
      const s = yield* testSlot('statusbar.items', undefined, false, [7, 1, 6, 4, 2, 5, 3])
      for (const rank of [1, 2, 3, 4, 5, 6, 7]) s.expect(item(rank)).toExist()
      s.expect(overflow).toBeAbsent()
      const phone = yield* testSlot('statusbar.items', undefined, true, [7, 1, 6, 4, 2, 5, 3])
      phone.expect(item(7)).toExist().expect(overflow).toBeAbsent()
    }),
  )

  // The menu drew the items from the fourth on whatever the budget: five inline on a wide page put the fourth and fifth
  // in the row and in the menu at once.
  it.effect('opens the wide thread header overflow on exactly the items past the five it keeps', () =>
    Effect.gen(function* () {
      const s = yield* testSlot('thread.header.actions', undefined, false, [7, 1, 6, 4, 2, 5, 3])
      s.expect(item(5)).toExist().expect(item(6)).toBeAbsent().click(overflow)
      s.expect(Locator.inside(menu, item(6)))
        .toExist()
        .expect(Locator.inside(menu, item(7)))
        .toExist()
        .expect(Locator.inside(menu, item(4)))
        .toBeAbsent()
        .expect(Locator.inside(menu, item(5)))
        .toBeAbsent()
        .expect(item(5))
        .toHaveCount(1)
    }),
  )

  it.effect('keeps five thread header items inline on a wide page', () =>
    Effect.gen(function* () {
      const s = yield* testSlot('thread.header.actions')
      s.expect(item(1)).toExist().expect(item(3)).toExist().expect(item(5)).toExist().expect(overflow).toBeAbsent()
    }),
  )

  // The budget is the slot's declaration, not its name: the layout knows no shell slot (audit row 13).
  it.effect('budgets a slot by what it declares: none draws every item, any slot may fold past its own count', () =>
    Effect.gen(function* () {
      const undeclared = yield* testSlot('thread.header.actions', undefined, false, [7, 1, 6, 4, 2, 5, 3], null)
      undeclared.expect(item(7)).toExist().expect(overflow).toBeAbsent()
      const declared = yield* testSlot('plugin.toolbar', undefined, false, [5, 1, 4, 2, 3], { wide: 2, phone: 1, label: 'More tools' })
      declared.expect(item(1)).toExist().expect(item(2)).toExist().expect(item(4)).toBeAbsent().expect(Locator.attr('aria-label', 'More tools')).toExist()
    }),
  )

  it.effect('does not budget contextual slots or a single selected item', () =>
    Effect.gen(function* () {
      const contextual = yield* testSlot('thread.composer.accessories')
      contextual.expect(item(5)).toExist().expect(overflow).toBeAbsent()
      const selected = yield* testSlot('thread.header.actions', 'item-5')
      selected.expect(item(5)).toExist().expect(item(1)).toBeAbsent().expect(overflow).toBeAbsent()
    }),
  )
})
