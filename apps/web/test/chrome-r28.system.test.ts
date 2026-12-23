import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { platform, pressKey, seeVisible, type Viewport, waitStep } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Owner round 28 on the running page, at 1280 and 390 px:
 *
 * 1. #4 a rail item's menu renames its panel kind: the rail draws the person's name.
 * 2. #8 the palette's This thread rows need the query's words: "settings" lists Open settings first.
 *
 * Red-first: before the change the rail menu offered no Rename and "settings" put "This thread" first (r28-img7). The
 * filter bar of Settings › Plugins (#2) is measured in `settings-boxes`.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** ⌘K, then "settings": the first row is Open settings, and no This thread row is listed for it. */
const paletteFor = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, 'Escape')
    yield* pressKey(page, 'ControlOrMeta+k')
    yield* seeVisible(page, '#palette-input', 10_000)
    yield* Effect.promise(() => page.locator('#palette-input').fill('settings'))
    yield* waitStep({ page, step: 'see Open settings', locator: page.getByRole('option').filter({ hasText: 'Open settings' }).first() })
    const first = yield* Effect.promise(() => page.getByRole('option').first().innerText())
    assert.include(first, 'Open settings')
    assert.strictEqual(yield* Effect.promise(() => page.getByText('This thread', { exact: true }).count()), 0)
  })

describe('owner round 28 chrome', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a rail item renames its panel, and the palette matches its query',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession('[]')
          const wide = yield* open(desktop)
          yield* ready(wide)

          const usage = wide.locator('[data-wb-rail-item]', { hasText: 'Usage' }).first()
          yield* waitStep({ page: wide, step: 'see the Usage rail item', locator: usage })
          yield* Effect.promise(() => usage.click({ button: 'right' }))
          yield* waitStep({ page: wide, step: 'see Rename', locator: wide.locator('[data-tab-menu-item="rename"]') })
          yield* Effect.promise(() => wide.locator('[data-tab-menu-item="rename"]').click())
          const field = wide.locator('[data-tab-title-input]')
          yield* waitStep({ page: wide, step: 'see the title field', locator: field })
          yield* Effect.promise(() => field.fill('Spend'))
          yield* Effect.promise(() => field.press('Enter'))
          yield* waitStep({ page: wide, step: 'see the rail draw the new name', locator: wide.locator('[data-wb-rail-item]', { hasText: 'Spend' }).first() })
          yield* paths.shoot(wide, 'chrome-r28-01-rail-desktop.png')

          yield* paletteFor(wide)
          yield* paths.shoot(wide, 'chrome-r28-03-palette-desktop.png')
          yield* Effect.promise(() => wide.close())

          const narrow = yield* open(phone)
          yield* ready(narrow)
          yield* paletteFor(narrow)
          yield* paths.shoot(narrow, 'chrome-r28-05-palette-phone.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => narrow.close())
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
