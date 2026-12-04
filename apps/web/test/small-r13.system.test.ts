import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { fill, openSession, openSettings, platform, press, seeText, seeVisible, settingsTab, type Viewport } from './dev-session.ts'

/**
 * Owner round 13, the lead's four small answers (R13-K): `web.fontSize` sizes the conversation only, with a live preview
 * in Settings › General (DSH's Font size row, a number with its px unit); a thread pane under 22rem folds the composer's
 * folder chip into ⋯ and draws the model chip's short name; the WebMCP bar's copy control is an icon whose tip says
 * Copied. Screenshots: `apps/web/artifacts/small-r13/` (`MAOCODE_SCREENSHOTS=1`).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const fontSizeOf = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(element => getComputedStyle(element).fontSize),
  )

const prepare = (paths: { readonly artifacts: string }) =>
  globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'
    ? Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/small-r13`, { recursive: true }))
    : Effect.void

describe('web: owner round 13, the four small answers', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'web.fontSize sizes the timeline and the composer from a live Settings preview, and nothing else',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi, here is the answer.'] }]))
          yield* prepare(paths)
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi, here is the answer.')
          assert.strictEqual(yield* fontSizeOf(page, '#messages'), '14px', 'the default conversation size')
          const railBefore = yield* fontSizeOf(page, '#threads')

          yield* openSettings(page, desktop)
          const row = '[role="dialog"] li[data-key="web.fontSize"]'
          yield* seeVisible(page, row, 20_000)
          assert.strictEqual(yield* Effect.promise(() => page.locator(`${row} [data-setting-unit]`).innerText()), 'px', 'DSH’s unit inside the field')
          yield* Effect.promise(() => page.locator('#setting-web-fontSize').fill('17'))
          // Live: the sample follows the typed number before it is saved.
          assert.strictEqual(yield* fontSizeOf(page, `${row} [data-font-preview]`), '17px')
          yield* Effect.promise(() => page.mouse.move(0, 0))
          yield* Effect.promise(() => page.locator(`${row} [data-font-preview]`).scrollIntoViewIfNeeded())
          yield* paths.shoot(page, 'small-r13/font-size-desktop-01-settings.png')
          yield* press(page, '#setting-web-fontSize', 'Enter')
          yield* Effect.promise(() => page.locator(`${row}[data-modified="true"]`).waitFor({ timeout: 10_000 }))
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          yield* Effect.promise(() =>
            page.waitForFunction(() => getComputedStyle(document.querySelector('#messages') ?? document.body).fontSize === '17px', null, { timeout: 10_000 }),
          )
          assert.strictEqual(yield* fontSizeOf(page, '#message-draft'), '17px', 'the composer reads at the conversation’s size')
          assert.strictEqual(yield* fontSizeOf(page, '#threads'), railBefore, 'the rest of the page keeps its size')
          yield* paths.shoot(page, 'small-r13/font-size-desktop-02-thread.png')

          const small = yield* open(phone)
          yield* openSettings(small, phone)
          yield* settingsTab(small, 'General')
          yield* seeVisible(small, row, 20_000)
          yield* Effect.promise(() => small.locator(`${row} [data-font-preview]`).scrollIntoViewIfNeeded())
          assert.strictEqual(yield* fontSizeOf(small, `${row} [data-font-preview]`), '17px', 'every page follows the saved size')
          yield* paths.shoot(small, 'small-r13/font-size-phone-01-settings.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and one Chromium, a turn, a Settings save and a second page.
      120_000,
    )

  })
})
