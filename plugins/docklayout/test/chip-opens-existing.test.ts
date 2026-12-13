// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import type { IslandParams } from '@notrecode/web-plugin'
import { emptyDocument, registerDemoKinds } from './ui-host.ts'
import { createRegistry, slotItemKey } from '../src/ui/body.ts'
import { LayoutMessage, type LayoutModel } from '../src/ui/model.ts'
import { makeLayoutPart } from '../src/ui/update.ts'

/**
 * Owner round 33 (r33-img4): the status bar's "1/1 host" chip opened a second Fleet tab though one was open. A slot item
 * (a status chip, a header button) that asks for a panel goes to the open one of that kind and params, as VS Code's
 * status bar items reveal their view; a panel asking for another one still opens a new tab.
 */
const setup = async () => {
  const registry = createRegistry<IslandParams>()
  registerDemoKinds(registry)
  await registry.load('notes')
  const part = makeLayoutPart({ registry, defaultDocument: emptyDocument })
  let model: LayoutModel = { ...part.layoutInit().model, restored: true }
  const send = (message: LayoutMessage) => {
    model = part.layoutUpdate(model, message).model
    return model
  }
  return { send, current: () => model }
}

const chip = `${slotItemKey({ slot: 'statusbar.items', id: 'fleet.count' })}#default`
const asks = (instance: string, params: Record<string, string> = {}) =>
  LayoutMessage.BodyEmitted({ instance, body: 'notes', event: { _tag: 'OpenPanel', kind: 'notes', params } })

describe('a status chip that opens a panel', () => {
  it('focuses the open panel of that kind instead of opening another', async () => {
    const { send, current } = await setup()
    send(LayoutMessage.OpenedPanel({ kind: 'notes', params: {} }))
    send(LayoutMessage.OpenedPanel({ kind: 'counter', params: {} }))
    const [notes] = Object.keys(current().layout.panels)
    send(asks(chip))
    expect(Object.values(current().layout.panels).filter(panel => panel.kind === 'notes')).toHaveLength(1)
    expect(Object.values(current().layout.groups).find(group => group.id === current().layout.active)?.active).toBe(notes)
  })

  it('opens one when none is open or the open one shows other params, and a panel asking still opens a new tab', async () => {
    const { send, current } = await setup()
    send(asks(chip))
    expect(Object.keys(current().layout.panels)).toHaveLength(1)
    send(asks(chip, { topic: 'b' }))
    expect(Object.keys(current().layout.panels)).toHaveLength(2)
    const [first] = Object.keys(current().layout.panels)
    send(asks(first ?? ''))
    expect(Object.keys(current().layout.panels)).toHaveLength(3)
  })
})
