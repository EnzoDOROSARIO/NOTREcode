import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * Dogfood 2026-12-05 d-phone #11: at 390 px the composer's tools chip read "Al" (its "All tools" cut to two letters).
 * A phone draws the chip as its wrench alone, a 44 px target whose name stays its accessible label and tip, as the run
 * state keeps its dot; a desktop keeps the words. Screenshots of a thread under `apps/web/artifacts/composer-chips/`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The chip's words: drawn whole, or not drawn at all (left to its label); never cut to a stub. */
const label = (page: Page) =>
  Effect.promise(() =>
    page.locator('[data-thread-tools]:visible').evaluate(chip => {
      const words = chip.querySelector('[data-part="tools-label"]')
      const box = words?.getBoundingClientRect()
      return {
        shown: box !== undefined && box.width > 1,
        // Words left to the label are moved out of the flow on purpose; words in the flow narrower than they are, cut.
        cut: words instanceof HTMLElement && getComputedStyle(words).position !== 'absolute' && words.scrollWidth > words.clientWidth + 1,
        width: chip.getBoundingClientRect().width,
        name: chip.getAttribute('aria-label') ?? '',
      }
    }),
  )

describe('web: the composer chips on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the tools chip is its words on a desktop and its wrench on a phone, never a cut stub',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }, { text: ['Done.'] }]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            // In a thread the row also holds the folder chip, as the dogfood's was.
            yield* Effect.promise(async () => {
              await page.locator('#message-draft').click()
              await page.keyboard.type(`chips at ${viewport.name}`)
              await page.getByRole('button', { name: 'Send', exact: true }).click()
              await page.getByText('Done.').first().waitFor({ timeout: 30_000 })
            })
            yield* seeAttached(page, '[data-thread-tools]:not([disabled])')
            // The row settles once the model chip names its model: the tools chip shares what is left.
            yield* seeText(page, '#model-chip', 'scripted')
            yield* seeAttached(page, '[data-part="meter-stats"]')
            yield* paths.shoot(page, `composer-chips/${viewport.name}.png`)
            const chip = yield* label(page)
            assert.isFalse(chip.cut, `${viewport.name}: the chip's words are not cut`)
            assert.include(chip.name, 'All tools', 'the chip keeps its name for screen readers')
            if (viewport.name === 'phone') {
              assert.isFalse(chip.shown, 'a phone draws the wrench alone')
              assert.isAtLeast(Math.round(chip.width), 44, 'a 44 px target')
            } else assert.isTrue(chip.shown, 'a desktop shows the words')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process and two pages.
      90_000,
    )
  })
})
