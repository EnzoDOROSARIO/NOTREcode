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

const centerOf = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    if (box === null) throw new Error(`${selector} is not drawn`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width }
  })

/** Press, move past the threshold, hold over `to` until `shown` is attached, run `during`, release. */
const drag = <E, R>(
  page: Page,
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  shown: string,
  during: Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    yield* Effect.promise(async () => {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 8, from.y + 4, { steps: 4 })
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.locator(shown).first().waitFor({ state: 'attached', timeout: 10_000 })
    })
    yield* during
    yield* Effect.promise(() => page.mouse.up())
  })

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

          // A folder of VCS graph and Usage, opened: dragging VCS graph past Usage inside it keeps it open and reorders.
          yield* drag(
            page,
            yield* centerOf(page, `${railItems}[data-tip="Usage"]`),
            yield* centerOf(page, `${railItems}[data-tip="VCS graph"]`),
            `${railItems}[data-fold-target="true"]`,
            Effect.void,
          )
          const tile = '[data-wb-rail="left"] [data-wb-rail-folder]'
          yield* seeVisible(page, tile, 10_000)
          yield* Effect.promise(() => page.locator(tile).click())
          const popover = '[data-wb-folder-popover]'
          const views = `${popover} [data-wb-folder-view]`
          yield* seeVisible(page, `${views} >> nth=1`, 30_000)
          const order = () => Effect.promise(() => page.locator(views).evaluateAll(items => items.map(item => item.textContent?.trim() ?? '')))
          assert.deepStrictEqual(yield* order(), ['VCS graph', 'Usage'])
          const last = yield* centerOf(page, `${views} >> nth=1`)
          yield* drag(
            page,
            yield* centerOf(page, `${views} >> nth=0`),
            { x: last.x + last.width / 2 - 4, y: last.y },
            `${views}[data-insert="after"]`,
            Effect.gen(function* () {
              yield* seeVisible(page, popover)
              yield* paths.shoot(page, 'rail-r31/desktop-03-folder-reorder-drag.png')
            }),
          )
          yield* Effect.promise(() =>
            page.waitForFunction(selector => document.querySelector(selector)?.textContent?.trim() === 'Usage', `${popover} [data-wb-folder-view]`, {
              timeout: 10_000,
            }),
          )
          yield* seeVisible(page, popover)
          assert.deepStrictEqual(yield* order(), ['Usage', 'VCS graph'])
          yield* paths.shoot(page, 'rail-r31/desktop-04-folder-reordered.png')

          // Its own icon and name (Arc's and Notion's icon picker): the tile wears the icon instead of the preview.
          yield* Effect.promise(() => page.locator(`${popover} [data-wb-folder-icon="book"]`).click())
          yield* seeVisible(page, `${tile} [data-wb-folder-glyph="book"]`, 10_000)
          yield* Effect.promise(() => page.locator(`${popover} [data-wb-folder-name]`).fill('Insights'))
          yield* Effect.promise(() => page.locator(`${popover} [data-wb-folder-name]`).press('Enter'))
          yield* seeVisible(page, `${tile}[data-tip^="Insights"]`, 10_000)
          yield* paths.shoot(page, 'rail-r31/desktop-05-folder-icon.png')
          yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
          // A phone draws no rail: its sheet lists the folder with its icon and name.
          yield* seeVisible(page, '[data-wb-switcher] [data-wb-rail-add="left"]', 30_000)
          yield* Effect.promise(() => page.locator('[data-wb-switcher] [data-wb-rail-add="left"]').click())
          yield* seeVisible(page, '[data-wb-rail-add-popover] [data-wb-rail-section-head] [data-wb-folder-glyph="book"]', 30_000)
          yield* Effect.promise(() => page.locator('[data-wb-rail-add-popover] [data-wb-rail-section-head]').click())
          yield* paths.shoot(page, 'rail-r31/phone-02-sheet-folder-icon.png')
          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      180_000,
    )
  })
})
