import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openSettings, platform, settingsTab, type Viewport } from './dev-session.ts'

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
          // One group draws its active tab only: Usage opens last so its panel is drawn behind the dialog.
          yield* openKind(page, 'traces')
          yield* openKind(page, 'usage')
          yield* Effect.promise(() => page.locator('#open-settings').click())
          yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab', { name: 'Usage', exact: true }).click())
          // Nothing was recorded in this session, so the chart names the first step and draws no bar.
          yield* Effect.promise(() => page.getByRole('dialog').getByText('No model call recorded per provider in this window yet.').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab', { name: 'Traces', exact: true }).click())
          yield* paths.shoot(page, 'desktop-usage-settings-01-both.png')
          // The panel behind the dialog still draws its own Usage view.
          // It mounts on its own schedule: wait for it instead of counting at once (counting raced it, 2 runs in 6).
          yield* Effect.promise(() =>
            page
              .locator('[data-wb-body] #usage-island')
              .getByText('No model call recorded per provider in this window yet.')
              .waitFor({ state: 'attached', timeout: 0 }),
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})

/**
 * The island's chunk is what a first open waits for: the shell drew an empty div until it arrived, so Settings › Usage
 * was a blank box for about a second (QA 2026-11-28 item 3). The placeholder now carries the panel's shape and one busy
 * line; the request is held here so the window is the test's to observe, on the desktop and on a phone.
 */
describe('Settings › Usage while its island chunk loads', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'says it is reading usage while the chunk loads, then settles into the panel',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          // Each page holds the island's own chunk, so the window between the click and the panel is the test's to
          // observe. Routing a page turns its HTTP cache off, so the phone's pass pays the load a first open pays.
          for (const viewport of [desktop, { name: 'phone', width: 390, height: 844, touch: true }] as const) {
            const page = yield* open(viewport)
            const held = yield* Effect.promise(() => {
              let release = () => {}
              const waiting = new Promise<void>(resolve => {
                release = resolve
              })
              return page
                .route('**/usage-component*', async route => {
                  await waiting
                  await route.continue()
                })
                .then(() => release)
            })
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Usage')
            // Held: the section is drawn, its busy line says the read has not run, and it claims nothing about usage.
            yield* Effect.promise(() => page.getByRole('dialog').locator('#usage [aria-busy="true"]').waitFor({ state: 'visible', timeout: 10_000 }))
            yield* Effect.promise(async () => {
              const busy = await page.getByRole('dialog').locator('#usage').innerText()
              assert.strictEqual(busy, 'Reading usage…', 'the loading panel says what it is doing')
            })
            yield* paths.shoot(page, `usage-loading-${viewport.name}.png`)
            held()
            // The settled panel is asserted on the desktop pass; the phone pass pays the same first open to observe the
            // busy line the finding is about.
            if (viewport === desktop)
              yield* Effect.promise(() =>
                page.getByRole('dialog').getByText('No model call recorded per provider in this window yet.').waitFor({ timeout: 30_000 }),
              )
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // One dev process and two Chromium pages, one after the other.
      90_000,
    )
  })
})
