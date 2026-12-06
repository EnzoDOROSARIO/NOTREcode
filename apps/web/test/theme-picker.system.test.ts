import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, openSettings, platform, seeAttached, settingsTab, type Viewport } from './dev-session.ts'

/**
 * Settings › Appearance's theme picker and the palette's quick pick, at a desk and on a phone: Light | Dark | System as
 * one segmented control, the themes as small cards under Still and Animated with the theme the pointer is over drawn in
 * the pane beside the list, and `Change theme…` previewing a theme on the page as the arrows move (owner round 41).
 *
 * `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/theme-picker/<step>.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

describe('web: the theme picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the picker at 1280 and the palette quick pick beside it',
      () =>
        Effect.gen(function* () {
          const { paths, open } = yield* openSession('[]')
          const page = yield* open(desktop)
          yield* openSettings(page, desktop)
          yield* settingsTab(page, 'General')
          // The Settings dialog scopes the picker: the rail's theme switch carries `data-theme-mode` too.
          const dialog = page.getByRole('dialog')
          // The segmented control and the list, with the chosen theme in the pane beside it.
          yield* seeAttached(page, '[data-theme-pane]')
          yield* paths.shoot(page, 'theme-picker/01-appearance-desktop.png')
          // The pointer over a moving theme: the pane follows it, and the page keeps the theme it has.
          yield* Effect.promise(() => dialog.locator('[data-theme-name="koi-pond"]').hover())
          yield* Effect.promise(() => dialog.locator('[data-theme-pane="koi-pond"]').waitFor({ state: 'attached', timeout: 10_000 }))
          yield* paths.shoot(page, 'theme-picker/02-hover-preview-desktop.png')
          // The quick pick over the page: Change theme… opens it, and the arrows preview the theme they move to.
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.keyboard.press('Meta+k'))
          yield* Effect.promise(async () => {
            await page.locator('#palette-input').fill('theme')
            await page.locator('[data-value="action:theme.choose:page:pick"]').click({ timeout: 20_000 })
          })
          yield* seeAttached(page, '[data-value="action:theme.choose:theme:koi-pond"]')
          yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          yield* paths.shoot(page, 'theme-picker/03-quick-pick-desktop.png')
        }).pipe(Effect.scoped),
      // Justified: one dev process and a browser.
      120_000,
    )

    it.effect(
      'the picker at 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open } = yield* openSession('[]')
          const small = yield* open(phone)
          yield* openSettings(small, phone)
          yield* settingsTab(small, 'General')
          // The pane comes first on a phone: there is nothing to hover, so it shows the theme the page has.
          yield* seeAttached(small, '[data-theme-pane]')
          yield* seeAttached(small, '[data-theme-group="still"]')
          yield* paths.shoot(small, 'theme-picker/04-appearance-phone.png')
        }).pipe(Effect.scoped),
      // Justified: one dev process and a browser.
      120_000,
    )
  })
})
