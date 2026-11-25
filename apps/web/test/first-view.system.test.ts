import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from './dev-session.ts'

/**
 * The first screen fits (user feedback 2026-11-25 item 3): with the first-run checklist on the empty page the composer
 * is still inside the viewport and the page itself does not scroll, at 1440×900, 1280×720 and on a phone; every step is
 * listed, one row each, and only one is open (the first one left to do), so the done steps stay visible.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1440, height: 900, colorScheme: 'light' },
  { name: 'laptop-dark', width: 1280, height: 720, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light' },
]

const inside = (page: Page, selector: string, height: number) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    assert.isNotNull(box, selector)
    if (box === null) return
    assert.isAtLeast(box.y, 0, `${selector} starts inside the viewport`)
    assert.isAtMost(box.y + box.height, height, `${selector} ends inside the viewport (bottom ${box.y + box.height} of ${height})`)
  })

describe('the first screen', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows the composer and every onboarding step without scrolling the page',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.locator('#onboarding [data-step]').first().waitFor({ timeout: 0 }))
            yield* inside(page, '#message-draft', viewport.height)
            const scrolls = yield* Effect.promise(() => page.evaluate(() => document.scrollingElement?.scrollHeight ?? 0))
            assert.isAtMost(scrolls, viewport.height, 'the page itself does not scroll')
            const steps = page.locator('#onboarding [data-step]')
            const total = yield* Effect.promise(() => steps.count())
            assert.isAtLeast(total, 3, 'every step is listed')
            const done = yield* Effect.promise(() => page.locator('#onboarding [data-step][data-status="done"]').count())
            assert.isAtLeast(done, 1, 'done steps stay listed')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#onboarding [data-open="true"]').count()), 1, 'one step open')
            yield* inside(page, '#onboarding-title', viewport.height)
            yield* paths.shoot(page, `first-view-${viewport.name}-01.png`)

            // A done step opens on click (its hint and command) and the one that was open closes.
            const doneToggle = page.locator('#onboarding [data-step][data-status="done"] button[aria-expanded]').first()
            yield* Effect.promise(() => doneToggle.click())
            yield* Effect.promise(() => page.locator('#onboarding [data-step][data-status="done"][data-open="true"]').waitFor())
            assert.strictEqual(yield* Effect.promise(() => page.locator('#onboarding [data-open="true"]').count()), 1, 'still one step open')
            yield* inside(page, '#message-draft', viewport.height)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and Chromium, three viewports.
      60_000,
    )
  })
})
