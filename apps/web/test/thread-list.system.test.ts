import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openThreads, platform, seeAttached, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The sidebar's thread list as an Effect UI island (`plans/30-effect-ui.md`, phase 3): its rows, its search, the
 * current-thread mark, and the phone drawer's titles, which the shell now reads itself. Evidence lands as
 * `artifacts/thread-list-island-<scheme>-<viewport>.png` with `MAOCODE_SCREENSHOTS=1`.
 */
const title = 'Island thread'

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** The island's own controls: the component draws them, not the Foldkit body. */
const seeIsland = (page: Page) =>
  Effect.gen(function* () {
    yield* seeVisible(page, '#threads')
    yield* seeVisible(page, '#thread-search')
    yield* seeVisible(page, '#new-thread')
  })

const schemes = ['light', 'dark'] as const

describe('the thread list island', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws its rows at 1280 and 390 px in both schemes, and the drawer from the shell own titles',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          yield* ready(page)
          yield* Effect.promise(() => page.locator('#message-draft').fill(title))
          yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
          yield* seeText(page, '#messages', 'Done.')

          for (const scheme of schemes) {
            yield* Effect.promise(() => page.emulateMedia({ colorScheme: scheme }))
            yield* seeIsland(page)
            // The row of the thread the shell shows reads as current: the shell publishes it, the island draws it.
            yield* seeText(page, '#threads [data-thread]', title)
            yield* seeAttached(page, '#threads [data-thread][data-active="true"]')
            yield* paths.shoot(page, `thread-list-island-${scheme}-desktop.png`)
            // The phone shows one panel at a time: the switcher's Threads tab is the same island at 390 px.
            yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
            yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
            yield* openThreads(page, phone)
            yield* seeIsland(page)
            yield* paths.shoot(page, `thread-list-island-${scheme}-phone.png`)
            yield* Effect.promise(() => page.setViewportSize({ width: desktop.width, height: desktop.height }))
            yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ state: 'detached', timeout: 0 }))
          }

          // The titles the shell keeps for itself: a phone's drawer lists the thread from the shell's own
          // `threads.list` read, because that page used to live in the list's Foldkit Model.
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.locator('#open-sidebar').first().click())
          yield* Effect.promise(() => page.locator('[data-sidebar="open"]').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.locator('[data-drawer-row]', { hasText: title }).first().waitFor({ state: 'visible', timeout: 0 }))
          // One row for the one thread: the shell read its title itself, since that page left the list's Foldkit Model.
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-drawer-row]', { hasText: title }).count()), 1, 'the drawer lists the one thread')
          yield* paths.shoot(page, 'thread-list-island-phone-drawer.png')

          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one page resized across four viewports and a turn.
      180_000,
    )
  })
})
