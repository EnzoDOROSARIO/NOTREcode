import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { openSettings, openSession, platform, seeAttached, type Viewport } from './dev-session.ts'

/**
 * Settings' header (`QA web 2026-11-29`, findings 1): the dialog's own close button is painted in the panel's corner by
 * the `Dialog` recipe (`position: absolute`), and the `Expand` / `Open as tab` row was right-aligned to the panel's
 * content edge underneath it. Measured on the running page at 1280 the close covered 14 px of `Open as tab`; at 390 it
 * covered 41 of its 44 px, so the control a person taps closed the dialog instead of moving Settings into the layout.
 *
 * The check is geometry, not a class name: the three controls must not overlap, and the one under the pointer must be the
 * one a person aimed at.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** A control's box, and what a tap at its centre reaches: the topmost element there. */
const header = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.evaluate((query: string) => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect()
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
      }
      const target = document.querySelector(query)
      if (target === null) return null
      const own = box(target)
      const hit = document.elementFromPoint((own.left + own.right) / 2, (own.top + own.bottom) / 2)
      return { box: own, reached: hit !== null && target.contains(hit) }
    }, selector),
  )

const closeBox = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const close = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Close settings')
      if (close === undefined) return null
      const rect = close.getBoundingClientRect()
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    }),
  )

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('Settings’ header', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `keeps Expand, Open as tab and Close apart at ${viewport.width}px, and reaches the one aimed at`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors } = yield* openSession('[]')
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* seeAttached(page, '#settings-as-tab')

            const expand = yield* header(page, '#settings-expand')
            const tab = yield* header(page, '#settings-as-tab')
            const close = yield* closeBox(page)
            assert.isNotNull(expand, 'Expand is drawn')
            assert.isNotNull(tab, 'Open as tab is drawn')
            assert.isNotNull(close, 'Close settings is drawn')
            if (expand === null || tab === null || close === null) return

            assert.isFalse(overlaps(tab.box, close), `Open as tab (${JSON.stringify(tab.box)}) does not sit under Close (${JSON.stringify(close)})`)
            assert.isFalse(overlaps(expand.box, close), 'Expand does not sit under Close')
            assert.isFalse(overlaps(expand.box, tab.box), 'Expand and Open as tab are side by side')
            assert.isTrue(tab.reached, 'a tap at the middle of Open as tab lands on Open as tab')
            assert.isTrue(expand.reached, 'a tap at the middle of Expand lands on Expand')
            assert.deepEqual(pageErrors, [])
          }),
        { timeout: 120_000 },
      )
  })
})
