import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openSettings, platform, seeAttached, type Viewport } from './dev-session.ts'

/**
 * Settings' section list (`QA web 2026-12-01`, finding 8): a group heading is `aria-hidden` decoration over the rows, so
 * the only thing that makes it read as a heading is its shape. It differed from a row by `fg-subtle` and `xs` alone, and
 * the first row of the next group sat 4 px under the heading of the previous one: the list read as one flat column, and
 * a person could not tell "Agents & models" from the section under it.
 *
 * The check is what a person sees, not a class name: the heading is upper-cased text (computed `text-transform`), set
 * semibold and tracked (computed `font-weight` and `letter-spacing`), and the space above a group is wider than the gap
 * between the rows inside it.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The heading a person reads as a title, and the room above it: the previous group's last row is the neighbour. */
interface Heading {
  /** `getComputedStyle(h3).textTransform`: `uppercase` once the heading is styled as a heading. */
  readonly transform: string
  /** `getComputedStyle(h3).fontWeight`: `600` once the heading is semibold. */
  readonly weight: string
  /** `getComputedStyle(h3).letterSpacing`: `normal` until the heading is tracked. */
  readonly tracking: string
  /** Pixels between the bottom of the previous group's last row and the top of this heading. */
  readonly gapAbove: number
}

const heading = (page: Page, title: string) =>
  Effect.promise(() =>
    page.evaluate((group: string) => {
      const own = document.querySelector(`[data-settings-group="${group}"]`)
      if (own === null) return null
      const drawn = own.querySelector('h3')
      if (drawn === null) return null
      const previous = own.previousElementSibling
      if (previous === null) return null
      const rows = previous.querySelectorAll('[role="tab"]')
      const last = rows[rows.length - 1]
      if (last === undefined) return null
      const style = getComputedStyle(drawn)
      const measured: Heading = {
        transform: style.textTransform,
        weight: style.fontWeight,
        tracking: style.letterSpacing,
        gapAbove: drawn.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
      }
      return measured
    }, title),
  )

describe('Settings’ nav group headings', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `stands a group heading apart from the rows above it at ${viewport.width}px`,
        () =>
          Effect.gen(function* () {
            const { paths, open, pageErrors } = yield* openSession('[]')
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* seeAttached(page, '[data-settings-group="Agents & models"] h3')

            const agents = yield* heading(page, 'Agents & models')
            assert.isNotNull(agents, 'the Agents & models group draws a heading under the General group’s rows')
            if (agents === null) return

            assert.strictEqual(agents.transform, 'uppercase', 'the heading reads as a heading: upper-cased')
            assert.strictEqual(agents.weight, '600', `the heading reads as a heading: semibold (${agents.weight})`)
            assert.isTrue(agents.tracking !== 'normal' && agents.tracking !== '', `the heading reads as a heading: tracked (${agents.tracking})`)
            assert.isAtLeast(agents.gapAbove, 12, `a group starts at least 12 px under the previous group’s last row (${agents.gapAbove}px)`)

            yield* paths.shoot(page, `settings-nav-${viewport.name}.png`)
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // Boots the dev server (Vite + the runtime) and Chromium, then opens the Settings dialog.
        120_000,
      )
  })
})
