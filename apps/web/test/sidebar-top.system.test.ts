import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's sidebar (owner round 4, r4-img5): a 60 px labelled rail beside a 240 px thread column (owner round 12) with
 * no right edge but its own fill (owner round 11, r11-img5), under a head that hides and shows the sidebar
 * and goes Back, Forward, to a New thread and to the command palette.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const width = (page: Page, selector: string) => Effect.promise(async () => Math.round((await page.locator(selector).first().boundingBox())?.width ?? 0))
const threadOf = (page: Page) => new URL(page.url()).searchParams.get('thread') ?? ''

describe("web: DSH's sidebar head", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws DSH widths, hides and shows the sidebar, and goes back and forward between threads',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          const page = yield* open(desktop)
          yield* seeAttached(page, '[data-sidebar-top]')
          assert.strictEqual(yield* width(page, '[data-wb-rail="left"]'), 60, "DSH's 60 px rail")
          assert.strictEqual(yield* width(page, '[data-wb-dock="left"]'), 240, 'a 240 px thread column (owner round 12)')
          const fills = yield* Effect.promise(() =>
            Promise.all(
              ['[data-wb-dock-splitter="left"]', '[data-wb-dock="left"]'].map(selector =>
                page
                  .locator(selector)
                  .first()
                  .evaluate(element => getComputedStyle(element).backgroundColor),
              ),
            ),
          )
          assert.strictEqual(fills[0], fills[1], 'the column has no right edge line: its grip wears the sidebar fill at rest')
          for (const id of ['sidebar-toggle', 'history-back', 'history-forward', 'sidebar-new-thread', 'sidebar-palette'])
            assert.isNotNull(yield* Effect.promise(() => page.locator(`#${id}`).getAttribute('data-tip')), `#${id} names itself in a tip`)

          // Two threads, then Back returns to the first and Forward to the second.
          yield* fill(page, '#message-draft', 'One')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          const first = threadOf(page)
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* fill(page, '#message-draft', 'Two')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Second answer.')
          const second = threadOf(page)
          assert.notStrictEqual(first, second)
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-desktop.png')
          yield* Effect.promise(() => page.locator('#history-back').click())
          yield* Effect.promise(() => page.waitForFunction(id => new URL(location.href).searchParams.get('thread') !== id, second, { timeout: 10_000 }))
          yield* Effect.promise(() => page.locator('#history-forward').click())
          yield* Effect.promise(() => page.waitForFunction(id => new URL(location.href).searchParams.get('thread') === id, second, { timeout: 10_000 }))

          // Hide: the thread column goes, the rail and the head's Show stay; Show brings the column back.
          yield* Effect.promise(() => page.locator('#sidebar-toggle').click())
          yield* Effect.promise(() => page.locator('[data-wb-dock="left"]').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* seeAttached(page, '[data-wb-rail="left"]')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#sidebar-toggle').getAttribute('aria-label')), 'Show the sidebar')
          // Folded, the head keeps its open width and every button over the stage's corner (owner round 6), and the
          // top-left group's tabs start after it.
          for (const id of ['history-back', 'history-forward', 'sidebar-new-thread', 'sidebar-palette'])
            assert.isTrue(yield* Effect.promise(() => page.locator(`#${id}`).isVisible()), `#${id} stays while folded`)
          const head = yield* Effect.promise(() => page.locator('[data-wb-dock-top="left"] > *').first().boundingBox())
          assert.strictEqual(Math.round(head?.width ?? 0), 300, 'the head keeps its open width (60 px rail + 240 px column)')
          const firstTab = yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-tab]').first().boundingBox())
          assert.isAtLeast(firstTab?.x ?? 0, (head?.x ?? 0) + (head?.width ?? 0) - 1, 'the first tab starts after the head')
          const palette = yield* Effect.promise(() => page.locator('#sidebar-palette').boundingBox())
          assert.isAtMost((palette?.x ?? 0) + (palette?.width ?? 0), 300, 'the palette button sits inside the head')
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-folded-desktop.png')
          yield* Effect.promise(() => page.locator('#sidebar-toggle').click())
          yield* seeAttached(page, '[data-wb-dock="left"]')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and two scripted turns.
      90_000,
    )
  })
})
