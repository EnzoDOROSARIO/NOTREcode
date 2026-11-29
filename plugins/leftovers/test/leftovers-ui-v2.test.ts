// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { leftoversSettingsSection } from '../src/exposures.ts'

/**
 * Settings › Leftovers on the plugin UI API v2: the producer asks for `version: 2`, and the page mounts the module as an
 * Effect UI island. Its reads and its removal go to a scene; the operations behind them have their own tests
 * (`leftovers.test.ts`).
 */

const services = Layer.provideMerge(temporaryDatabase('leftovers-ui-v2.db'), NodeServices.layer)

const section = { slot: leftoversSettingsSection.slot, id: leftoversSettingsSection.id, module: leftoversSettingsSection.source.path }

const leftover = (id: string, removable: boolean, blocker: string | null) => ({
  id,
  kind: 'artifacts',
  title: `${id}.log`,
  detail: `detail ${id}`,
  since: 1_000,
  removable,
  blocker,
})

const click = (element: Element) => {
  if (element instanceof HTMLElement) element.click()
}

describe('Settings › Leftovers on Effect UI', () => {
  it('asks the page for the Effect UI body', () => {
    assert.deepStrictEqual(leftoversSettingsSection.source, { _tag: 'Module', path: 'ui/leftovers.js', version: 2 })
  })

  it.effect('lists the leftovers with the blockers inline, asks before removing, and removes through leftovers.remove', () =>
    Effect.gen(function* () {
      const calls: Array<string> = []
      const { mount } = yield* pluginSlots({
        plugin: 'leftovers',
        folder: 'plugins/leftovers',
        modules: [section],
        fixtures: [],
        call: operation => {
          calls.push(operation)
          if (operation === 'leftovers.remove') return { ok: true, output: { outcomes: [{ id: 'artifacts:old', removed: true, message: 'Removed.' }] } }
          if (operation !== 'leftovers.list') return undefined
          const removed = calls.includes('leftovers.remove')
          const items = [...(removed ? [] : [leftover('artifacts:old', true, null)]), leftover('artifacts:held', false, 'a run still reads it')]
          return { ok: true, output: { items, kinds: [{ kind: 'artifacts', state: 'ok', count: items.length, message: null }] } }
        },
      })
      const shown = yield* mount(section, {})
      yield* appeared(shown, '[data-leftovers-settings="section"] strong', '2 leftover(s)')
      yield* appeared(shown, '[data-leftover="artifacts:held"] span', ' Blocker: a run still reads it')
      click(yield* appeared(shown, '[data-leftover="artifacts:old"] input[type="checkbox"]'))
      click(yield* appeared(shown, 'button', 'Remove selected (1)'))
      yield* appeared(shown, 'p', 'Remove these leftovers? This cannot be undone.')
      assert.deepStrictEqual(calls, ['leftovers.list'], 'nothing is removed before the confirmation')
      click(yield* appeared(shown, 'button', 'Remove 1'))
      yield* appeared(shown, '[data-leftovers-settings="section"] strong', '1 leftover(s)')
      // The list read after the removal no longer names the item, so its outcome falls back to the id.
      yield* appeared(shown, 'p', '✓ artifacts:old: Removed.')
      assert.deepStrictEqual(calls, ['leftovers.list', 'leftovers.remove', 'leftovers.list'])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
