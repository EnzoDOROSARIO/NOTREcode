import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { maoCli, openSession, platform, pressKey, fill, seeAttached, seeGone, seeVisible, type Viewport } from './dev-session.ts'

/**
 * Rail round 31 (owner, 2026-12-05): the rail's icons as dense as DSH's and VS Code's activity bar, desktop and phone
 * screenshots of the rail and its Organize panel.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }

const railItems = '[data-wb-rail="left"] [data-wb-rail-group] > [data-wb-rail-item]'
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const organize = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* fill(page, '#palette-input', 'Organize rail')
    const row = '#palette-list [role="option"]'
    yield* Effect.promise(() => page.locator(row, { hasText: 'Organize rail' }).first().waitFor({ state: 'visible', timeout: 30_000 }))
    yield* Effect.promise(() => page.locator(row, { hasText: 'Organize rail' }).first().click())
    yield* seeVisible(page, '[data-rail-organize="left"]', 30_000)
  })

describe('rail round 31', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws dense rail icons; a view whose plugin is gone leaves the rail and Organize rail offers Remove',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession('[]', { env: { MAOCODE_WEB_ENABLE: 'tracing' } })
          const page = yield* open(desktop)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* seeVisible(page, `${railItems}[data-tip="Usage"]`, 30_000)
          const heights = yield* Effect.promise(() => page.locator(railItems).evaluateAll(items => items.map(item => item.getBoundingClientRect().height)))
          // VS Code's activity bar keeps 48 px icon-only items; DSH's labelled rail is denser than our first 48 px with a label.
          assert.isAtMost(Math.max(...heights), 42, `rail items ${heights.join(', ')} px tall`)
          yield* paths.shoot(page, 'rail-r31/desktop-01-rail.png')

          // Traces' plugin turned off: its view leaves the rail; Organize rail greys it with the reason and a Remove.
          yield* maoCli(home, ['plugins', 'disable', 'tracing'])
          yield* seeGone(page, `${railItems}[data-tip="Traces"]`)
          yield* organize(page)
          const gone = '[data-rail-organize="left"] [data-rail-row][data-unavailable]'
          yield* seeVisible(page, gone, 30_000)
          assert.strictEqual(yield* Effect.promise(() => page.locator(`${gone} [role="switch"]`).getAttribute('aria-checked')), 'false')
          assert.isTrue(yield* Effect.promise(() => page.locator(`${gone} [role="switch"]`).isDisabled()))
          assert.isTrue(yield* Effect.promise(() => page.locator('[data-rail-reset="left"]').isDisabled()), 'nothing to reset yet')
          yield* paths.shoot(page, 'rail-r31/desktop-02-organize-unavailable.png')
          yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
          yield* seeVisible(page, gone, 30_000)
          yield* paths.shoot(page, 'rail-r31/phone-01-organize-unavailable.png')
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          yield* Effect.promise(() => page.locator(`${gone} [data-rail-remove]`).click())
          yield* seeGone(page, gone)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      180_000,
    )
  })
})
