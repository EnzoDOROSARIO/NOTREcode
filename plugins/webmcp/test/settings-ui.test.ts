// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { polyfillKey } from '../src/contracts.ts'
import { settingsSection } from '../src/plugin.ts'

/**
 * Settings › WebMCP on the plugin UI API: the page mounts the module as an
 * Effect UI island. The switch is this browser's own opt-in, a `localStorage` entry, so it calls no operation: the scene
 * answers none, and a stray call would be refused.
 */

const services = Layer.provideMerge(temporaryDatabase('webmcp-settings-ui.db'), NodeServices.layer)

const section = { slot: settingsSection.slot, id: settingsSection.id, module: settingsSection.source.path }

const forgetOptIn = Effect.acquireRelease(
  Effect.sync(() => localStorage.removeItem(polyfillKey)),
  () => Effect.sync(() => localStorage.removeItem(polyfillKey)),
)

describe('Settings › WebMCP on Effect UI', () => {
  it('contributes its section as a module from its ui/ folder', () => {
    assert.deepStrictEqual(settingsSection.source, { _tag: 'Module', path: 'ui/settings.js' })
  })

  it.effect('the switch opts this browser into the polyfill, and switching it off says to reload', () =>
    Effect.gen(function* () {
      yield* forgetOptIn
      const { mount } = yield* pluginSlots({ plugin: 'webmcp', folder: 'plugins/webmcp', modules: [section], fixtures: [] })
      const shown = yield* mount(section, {})
      const toggle = yield* appeared(shown, '[data-webmcp-settings="off"] #webmcp-polyfill[role="switch"]:not([disabled])')
      if (toggle instanceof HTMLElement) toggle.click()
      yield* appeared(shown, '[data-webmcp-settings="on"] #webmcp-polyfill[aria-checked="true"]')
      assert.strictEqual(localStorage.getItem(polyfillKey), 'mcp-b')
      if (toggle instanceof HTMLElement) toggle.click()
      yield* appeared(shown, '#webmcp-polyfill-note', 'Reload the page to unload the polyfill.')
      assert.isNull(localStorage.getItem(polyfillKey))
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
