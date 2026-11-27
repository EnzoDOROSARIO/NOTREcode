import { describe, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import type { LayoutDocument } from '../src/layout/document.ts'
import { documentVersion, emptyLayout } from '../src/layout/schema.ts'
import { type Message, type Model } from '../src/model.ts'
import { initialModel } from '../src/panels.ts'
import { createRegistry, slotItemKey } from '../src/registry.ts'
import { makeUpdate } from '../src/update.ts'
import { makeView } from '../src/view.ts'
import { statusBody } from './demo/panels.ts'

const defaultDocument = (): LayoutDocument => ({ version: documentVersion, layout: emptyLayout, states: {} })
const testSlot = async (name: string, item?: string) => {
  const registry = createRegistry()
  for (const rank of [5, 1, 4, 2, 3]) {
    registry.registerSlotItem({ slot: name, id: `item-${rank}`, rank, before: rank === 4 ? ['item-3'] : [], body: () => Promise.resolve(statusBody) })
  }
  const update = makeUpdate({ registry, defaultDocument })
  const view = makeView(registry)
  const keys = registry.slotItems(name).map(slotItemKey)
  await Promise.all(keys.map(registry.load))
  const model = {
    ...initialModel({ document: defaultDocument(), kinds: registry.version() }),
    loaded: keys,
    states: Object.fromEntries(keys.map(key => [`${key}#default`, {}])),
  }
  const slot = item === undefined ? { name, input: {} } : { name, input: {}, item }
  return (...steps: ReadonlyArray<Scene.SceneStep<Model, Message, undefined>>) =>
    Scene.scene({ update, view: (model, h) => view(model, { slot }, h) }, Scene.given(model), ...steps)
}

const item = (rank: number) => Scene.selector(`[data-wb-slot-item="item-${rank}"]`)
const overflow = Scene.selector('[data-wb-slot-overflow]')

describe('docked slot budgets', () => {
  for (const name of ['thread.header.actions', 'statusbar.items']) {
    it(`keeps the first three ordered ${name} items inline and lazily mounts the rest`, async () => {
      const scene = await testSlot(name)
      scene(
        Scene.expect(item(1)).toExist(),
        Scene.expect(item(2)).toExist(),
        Scene.expect(item(4)).toExist(),
        Scene.expect(item(3)).toBeAbsent(),
        Scene.expect(item(5)).toBeAbsent(),
        Scene.click(overflow),
        Scene.expect(item(3)).toExist(),
        Scene.expect(item(5)).toExist(),
        Scene.click(overflow),
        Scene.expect(item(5)).toBeAbsent(),
      )
    })
  }

  it('does not budget contextual slots or a single selected item', async () => {
    const contextual = await testSlot('thread.composer.accessories')
    contextual(Scene.expect(item(5)).toExist(), Scene.expect(overflow).toBeAbsent())
    const selected = await testSlot('thread.header.actions', 'item-5')
    selected(Scene.expect(item(5)).toExist(), Scene.expect(item(1)).toBeAbsent(), Scene.expect(overflow).toBeAbsent())
  })
})
