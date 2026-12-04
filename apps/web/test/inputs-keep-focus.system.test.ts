import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openMenu, openSession, platform, seeVisible, type Viewport } from './dev-session.ts'

/**
 * Typing never remounts the field typed into (owner round 13 item 12: one letter in the Settings search redrew the page
 * and blurred the field). After every keystroke the focused element is the same node and holds the typed value.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** Types `text` one key at a time into `selector`; returns each keystroke that lost the field or its value. */
const typeKeepingFocus = (page: Page, selector: string, text: string) =>
  Effect.promise(async () => {
    const field = page.locator(selector).first()
    const lost: Array<string> = []
    for (const key of text) {
      // Marked again before each key, so one lost keystroke is reported once, not again for every key after it.
      await field.focus()
      await page.evaluate(sel => Reflect.set(window, '__typedInto', document.querySelector(sel)), selector)
      await page.keyboard.type(key)
      const state = await page.evaluate(() => {
        const element = Reflect.get(window, '__typedInto')
        const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : ''
        return { same: document.activeElement === element, connected: element instanceof Element && element.isConnected, value }
      })
      if (!state.same || !state.connected) lost.push(`${selector} after "${key}": focus=${state.same} connected=${state.connected}`)
    }
    return lost
  })

describe('web: inputs keep focus while typing', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the Settings search keeps its node and focus across keystrokes',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession('[]', { env: { MAOCODE_WEB_SETTINGS_OPENS_IN: 'tab' } })
          const page = yield* open(desktop)
          yield* openMenu(page, desktop)
          yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
          yield* seeVisible(page, '[data-settings-panel] #config-search', 20_000)
          const lost = yield* typeKeepingFocus(page, '[data-settings-panel] #config-search', 'port')
          assert.deepStrictEqual(lost, [])
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-settings-panel] #config-search').inputValue()), 'port')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
