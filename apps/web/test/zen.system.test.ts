import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { platform, pressKey, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Zen mode (VISION §10.23): one panel alone, no docks, no tab strips, and the layout untouched behind it, so leaving
 * puts back exactly what was there. Ctrl+Alt+Z on a keyboard, the palette row on a phone (no group menu there), and
 * the corner button or Escape to leave.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const phone = { width: 390, height: 844 }

const answer = JSON.stringify([
  {
    text: [
      'The release has three parts, and only the last one can fail.',
      '\n\nThe build is the same as yesterday, so it comes from the cache. The migration adds one column and takes no lock.',
      '\n\nThe rollout is the part to watch: it moves one machine at a time and stops by itself when a health check fails twice.',
      '\n\nStart it whenever you like.',
    ],
  },
])

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

/** The palette from the keyboard: a phone has no rail buttons for it. */
const runPaletteAction = (page: Page, label: string) =>
  Effect.promise(async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await page.fill('#palette-input', label)
    await page.locator('#palette', { hasText: label }).waitFor()
    await page.press('#palette-input', 'Enter')
  })

describe('zen mode', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows the focused panel alone on a desktop and a phone, and restores the layout on leaving',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession(answer)
          const page = yield* open(desktop)
          yield* ready(page)
          // Something to read: zen leaves the messages and one row to write in.
          yield* Effect.promise(() => page.fill('#message-draft', 'What can go wrong with the release?'))
          yield* Effect.promise(() => page.press('#message-draft', 'Enter'))
          yield* Effect.promise(() => page.locator('#messages').getByText('Start it whenever you like.').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.locator('#interrupt').waitFor({ state: 'detached', timeout: 0 }))
          const tabs = yield* count(page, '[data-wb-tab]')
          const docks = yield* count(page, '[data-wb-dock]')
          assert.isAtLeast(tabs, 2, 'the default layout has tabs')
          assert.isAtLeast(docks, 1, 'the default layout has a sidebar')

          // Keyboard: the focused panel alone, its composer still there, no sidebars and no tab strips.
          // The layout's keys stay out of a text field, and sending leaves the focus in one.
          yield* Effect.promise(() => page.locator('#message-draft').blur())
          yield* pressKey(page, 'Control+Alt+z')
          yield* Effect.promise(() => page.locator('[data-wb-root][data-wb-zen]').waitFor({ timeout: 5000 }))
          assert.strictEqual(yield* count(page, '[data-wb-dock]'), 0, 'no sidebar in zen mode')
          assert.strictEqual(yield* count(page, '[data-wb-tab]'), 0, 'no tab strips in zen mode')
          yield* Effect.promise(() => page.locator('#message-draft').waitFor())

          // Its composer is one row until it is focused or holds a draft.
          const controls = page.locator('[data-part="composer-bar"]')
          yield* Effect.promise(() => page.locator('#message-draft').blur())
          yield* Effect.promise(() => controls.waitFor({ state: 'hidden' }))
          yield* Effect.promise(() => page.locator('[data-loading]').waitFor({ state: 'detached' }))
          yield* paths.shoot(page, 'zen/desktop-01-zen.png')
          yield* Effect.promise(() => page.locator('#message-draft').focus())
          yield* Effect.promise(() => controls.waitFor({ state: 'visible' }))
          yield* Effect.promise(() => page.keyboard.type('Half a thought'))
          yield* Effect.promise(() => page.locator('[data-holds-draft]').waitFor())
          yield* Effect.promise(() => page.locator('#message-draft').blur())
          assert.isTrue(yield* Effect.promise(() => controls.isVisible()), 'a draft keeps the controls that send it')
          yield* Effect.promise(() => page.fill('#message-draft', ''))

          // The corner button leaves (Escape in the composer is the composer's), and the layout comes back as it was.
          yield* Effect.promise(() => page.locator('[data-wb-zen-exit]').click())
          yield* Effect.promise(() => page.locator('[data-wb-zen]').waitFor({ state: 'detached', timeout: 5000 }))
          assert.strictEqual(yield* count(page, '[data-wb-tab]'), tabs, 'the tab strips are back')
          assert.strictEqual(yield* count(page, '[data-wb-dock]'), docks, 'the sidebar is back')

          // A phone: the palette row, since the group menus are the desktop's.
          yield* Effect.promise(() => page.setViewportSize(phone))
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor())
          yield* runPaletteAction(page, 'Zen mode')
          yield* Effect.promise(() => page.locator('[data-wb-zen]').waitFor({ timeout: 5000 }))
          assert.isFalse(yield* Effect.promise(() => page.locator('#phone-nav').isVisible()), 'no bottom bar in zen mode')
          yield* paths.shoot(page, 'zen/phone-01-zen.png')
          yield* Effect.promise(() => page.locator('[data-wb-zen-exit]').click())
          yield* Effect.promise(() => page.locator('[data-wb-zen]').waitFor({ state: 'detached', timeout: 5000 }))
          yield* Effect.promise(() => page.locator('#phone-nav').waitFor({ state: 'visible', timeout: 5000 }))
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      liveTimeout,
    )
  })
})
