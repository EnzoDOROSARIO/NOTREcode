// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The thread header's plugin bodies on the plugin UI API (`plans/30-effect-ui.md`, phase 2b): the agent preset picker
 * and the watching chip, mounted as the page mounts them (`fixtures/plugin-slots.ts`); each plugin's own test asserts its
 * producer declares the module.
 */

const services = Layer.provideMerge(temporaryDatabase('thread-header-slots.db'), NodeServices.layer)

const picker = { slot: 'thread.header.actions', id: 'agent-presets.picker', module: 'ui/preset-picker.js' }
const watching = { slot: 'thread.header.actions', id: 'presence.watching', module: 'ui/watching.js' }

const watcher = (participant: string, name: string) => ({ participant, kind: 'human', via: 'web', name, runId: null, ageMillis: 1000, stale: false })

describe('the thread header bodies on Effect UI', () => {
  it.effect('the preset picker lists the presets, marks the default, and saves a pick then reads it back', () =>
    Effect.gen(function* () {
      const { mount } = yield* pluginSlots({
        plugin: 'agent-presets',
        folder: 'plugins/agent-presets',
        modules: [picker],
        fixtures: [
          { operation: 'agentPresets.list', reply: { ok: true, output: { presets: [{ id: 'careful', name: 'Careful', description: 'asks first' }] } } },
          { operation: 'agentPresets.resolve', reply: { ok: true, output: { preset: { id: 'careful' }, selectedBy: 'default' } } },
          { operation: 'agentPresets.set', reply: { ok: true, output: {} } },
        ],
      })
      const shown = yield* mount(picker, { threadId: 't-1' })
      const select = yield* appeared(shown, 'select[aria-label="Agent preset for the next turn"]:not([disabled])')
      assert.deepStrictEqual(
        [...select.querySelectorAll('option')].map(option => option.textContent),
        ['Agent: default (careful)', 'Agent: plain', 'Agent: Careful'],
      )
      assert.isTrue(select instanceof HTMLSelectElement)
      if (!(select instanceof HTMLSelectElement)) return
      select.value = 'careful'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      // The save, then the read again: the picker takes another pick once the answer is drawn back.
      yield* appeared(shown, 'select:not([disabled])')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('the watching chip counts the others and opens who they are', () =>
    Effect.gen(function* () {
      const { mount } = yield* pluginSlots({
        plugin: 'presence',
        folder: 'plugins/presence',
        modules: [watching],
        fixtures: [
          {
            operation: 'presence.watch',
            reply: {
              ok: true,
              output: {
                watching: 3,
                watchers: [watcher('web-dev', 'Me'), watcher('human:bea', 'Bea Arthur'), watcher('human:cy', 'Cy')],
                heartbeatMillis: 600_000,
                self: { participant: 'web-dev', session: 'web-1' },
              },
            },
          },
        ],
      })
      const shown = yield* mount(watching, { threadId: 't-1' })
      const chip = yield* appeared(shown, '[data-presence="watching"] button')
      assert.strictEqual(chip.getAttribute('aria-label'), '3 watching: Bea Arthur, Cy')
      if (chip instanceof HTMLElement) chip.click()
      yield* appeared(shown, 'ul[aria-label="Watching this thread"] li')
      assert.deepStrictEqual(
        [...shown.querySelectorAll('ul li span:nth-child(2)')].map(name => name.textContent),
        ['Bea Arthur', 'Cy'],
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
