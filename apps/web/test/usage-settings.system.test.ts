import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from './dev-session.ts'

/**
 * The Usage and Traces views are drawn in two places: their layout panel and their Settings tab. Opening Settings
 * while a Usage tab is open crashed the page (Foldkit: duplicate `h.submodel` slotId "Usage@usage", user feedback
 * 2026-11-25 item 1); each placement now has its own slot.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
const openKind = (page: Page, kind: string) =>
  Effect.promise(async () => {
    await page.locator('[data-wb-group]:has([data-thread-panel]) [data-wb-menu]').first().click()
    await page.locator(`[data-wb-open-kind="${kind}"]`).first().click()
    await page
      .locator(`[data-wb-tab][data-wb-kind="${kind}"], [data-wb-tab]:has-text("${kind === 'usage' ? 'Usage' : 'Traces'}")`)
      .first()
      .waitFor()
  })

describe('usage and traces in a tab and in Settings', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens Settings and its Usage and Traces tabs while their panels are open',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          const page = yield* open(desktop)
          yield* ready(page)
          yield* openKind(page, 'usage')
          yield* openKind(page, 'traces')
          yield* Effect.promise(() => page.locator('#open-settings').click())
          yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab', { name: 'Usage', exact: true }).click())
          yield* Effect.promise(() => page.getByRole('dialog').getByText('No model calls recorded per thread yet.').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab', { name: 'Traces', exact: true }).click())
          yield* paths.shoot(page, 'desktop-usage-settings-01-both.png')
          // The panel behind the dialog still draws its own Usage view.
          // It mounts on its own schedule: wait for it instead of counting at once (counting raced it, 2 runs in 6).
          yield* Effect.promise(() => page.getByText('No model calls recorded per thread yet.').first().waitFor({ state: 'attached', timeout: 0 }))
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
