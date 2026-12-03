// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { IslandParams } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { createRegistry, slotItemKey } from '../src/ui/body.ts'
import { LayoutMessage } from '../src/ui/model.ts'
import { FocusSelector } from '../src/ui/update.ts'
import { emptyDocument, labelBody, layoutHost } from './ui-host.ts'

/** `slots.test.ts` on the Effect UI layout part: the same slot budgets, drawn by the part's view in a scene. */

const testSlot = (name: string, item?: string, phone = false) =>
  Effect.gen(function* () {
    const registry = createRegistry<IslandParams>()
    for (const rank of [5, 1, 4, 2, 3]) {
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
    const slot = item === undefined ? { name, input: {} } : { name, input: {}, item }
    const { part, Host } = layoutHost({ registry, defaultDocument: emptyDocument }, { slot })
    const s = yield* HtmlScene.make(Host, {})
    return s.given({ ...part.layoutInit().model, loaded: keys, phone })
  })

const item = (rank: number) => Locator.attr('data-wb-slot-item', `item-${rank}`)
const overflow = Locator.attr('data-wb-slot-overflow')

describe('docked slot budgets', () => {
  // The status bar keeps three; the thread header three on a phone (five on a wide page, below).
  for (const [name, phone] of [
    ['statusbar.items', false],
    ['thread.header.actions', true],
  ] as const) {
    it.effect(`keeps the first three ordered ${name} items inline${phone ? ' on a phone' : ''} and lazily mounts the rest`, () =>
      Effect.gen(function* () {
        const s = yield* testSlot(name, undefined, phone)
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
  }

  it.effect('keeps five thread header items inline on a wide page', () =>
    Effect.gen(function* () {
      const s = yield* testSlot('thread.header.actions')
      s.expect(item(1)).toExist().expect(item(3)).toExist().expect(item(5)).toExist().expect(overflow).toBeAbsent()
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
