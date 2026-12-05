import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeGone, type Viewport, waitStep } from './dev-session.ts'

/**
 * Inspect ("Why is this here?", plugins/inspect) on the real page: Alt+click the inbox's Notifications button and the card
 * names the inbox plugin; its Disable plugin goes through the Plugins page (the impact dialog when others need it, then
 * the page's notice and Undo), which takes the button away, and that Undo brings it back. The palette's
 * "Inspect UI" turns the outlines on, and a phone (same installation) opens the card with a long press.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const folder = 'poc-2026-12-05/inspect'

const card = '[data-part="inspect-card"]'

/** A finger held on the first plugin item the phone draws, past the long-press delay: the browser's own pointer events. */
const longPress = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const target = [...document.querySelectorAll('[data-ui-item]')]
        .filter(item => !(item.getAttribute('data-ui-item') ?? '').startsWith('core:') && item.getAttribute('data-ui-item') !== 'inspect.card')
        .flatMap(item => [...item.children])
        .find(element => {
          const box = element.getBoundingClientRect()
          return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight
        })
      if (target === undefined) return null
      const box = target.getBoundingClientRect()
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }
      target.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'touch', bubbles: true, isPrimary: true }))
      return target.parentElement?.getAttribute('data-ui-item') ?? null
    }),
  )

describe('inspect', () => {
  it.live(
    'names the plugin behind an item, disables it from the card and undoes it, and opens the card with a long press on a phone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const session = yield* openSession('[]', { env: { MAOCODE_WEB_ENABLE: 'inspect' } })
        yield* fs.makeDirectory(path.join(session.paths.artifacts, folder), { recursive: true })
        const shoot = (page: Page, name: string) => session.paths.shoot(page, `${folder}/${name}.png`)

        const page = yield* session.open(desktop)
        yield* seeAttached(page, '[data-inspect="off"]')
        yield* waitStep({ page, step: 'the Notifications button', locator: page.locator('#open-notifications'), state: 'visible' })
        yield* Effect.promise(() => page.click('#open-notifications', { modifiers: ['Alt'] }))
        yield* waitStep({ page, step: 'the card names inbox', locator: page.locator(`${card} [data-inspect-plugin="inbox"]`), state: 'visible' })
        assert.strictEqual(yield* Effect.promise(() => page.locator(card).getAttribute('data-inspect-item')), 'open-notifications')
        assert.strictEqual(yield* Effect.promise(() => page.locator('[data-inspect-state]').innerText()), 'on · default')
        assert.isFalse(yield* Effect.promise(() => page.locator('#inbox-panel').isVisible()), 'Alt+click opened nothing')
        yield* Effect.promise(() => page.click(`${card} [data-inspect-action="explain"]`))
        yield* waitStep({
          page,
          step: 'the plan of ui.contributions',
          locator: page.locator('[data-part="inspect-plan"] li', { hasText: 'inbox/ui-inbox' }),
          state: 'visible',
        })
        yield* shoot(page, 'desktop-01-card')

        yield* Effect.promise(() => page.click(`${card} [data-inspect-action="disable"]`))
        yield* waitStep({ page, step: "the Plugins page's Undo", locator: page.locator('#plugin-manager-island #plugin-undo'), state: 'visible' })
        yield* seeGone(page, '#open-notifications')
        assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="inspect-undo"]').count()), 0, 'one Undo: the Plugins page’s')
        yield* shoot(page, 'desktop-02-undo')
        yield* Effect.promise(() => page.click('#plugin-undo'))
        yield* waitStep({ page, step: 'the Notifications button again', locator: page.locator('#open-notifications'), state: 'attached' })
        yield* pressKey(page, 'Escape')
        yield* waitStep({ page, step: 'Settings closed', locator: page.locator('#plugin-manager-island'), state: 'detached' })

        yield* pressKey(page, process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
        yield* fill(page, '#palette-input', 'Inspect UI')
        yield* pressKey(page, 'Enter')
        yield* seeAttached(page, '[data-inspect="on"]')
        yield* seeAttached(page, 'style[data-inspect-outlines]')
        yield* Effect.promise(() => page.click('#open-notifications', { modifiers: ['Alt'] }))
        yield* waitStep({ page, step: 'the card over the outlines', locator: page.locator(card), state: 'visible' })
        yield* shoot(page, 'desktop-03-outlines')

        const small = yield* session.open(phone)
        yield* seeAttached(small, '[data-inspect="on"]')
        const pressed = yield* longPress(small)
        assert.isNotNull(pressed, 'the phone draws a plugin item to press')
        yield* waitStep({ page: small, step: 'the card after a long press', locator: small.locator(card), state: 'visible' })
        assert.strictEqual(yield* Effect.promise(() => small.locator(card).getAttribute('data-inspect-item')), pressed)
        yield* shoot(small, 'phone-01-long-press')
        assert.deepStrictEqual(session.pageErrors, [])
      }).pipe(Effect.scoped, Effect.provide(platform)),
    240_000,
  )
})
