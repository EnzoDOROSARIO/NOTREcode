import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { DevSession, fill, openSettings, press, seeText, seeVisible, SessionLayer, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 13, the small answers a browser has to draw (R13-K): `web.fontSize` sizes the conversation only, with a live preview
 * in Settings › General (DSH's Font size row, a number with its px unit); a new thread keeps its folder chip in the start
 * bar and its model chip always reads a name (cut on a phone, the short one in a pane under 22rem). The WebMCP bar's
 * copy icon is `webmcp-copy.system.test.ts`'s. Screenshots: `apps/web/artifacts/small-r13/` (`NOTRECODE_SCREENSHOTS=1`).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
/** The smallest phones. */
const tight: Viewport = { name: 'tight', width: 340, height: 740, touch: true }

const fontSizeOf = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(element => getComputedStyle(element).fontSize),
  )

const shown = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().isVisible())

const prepare = (paths: { readonly artifacts: string }) =>
  globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'
    ? Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/small-r13`, { recursive: true }))
    : Effect.void

describe('web: owner round 13, the small answers', () => {
  // One server and one browser for the two: the font size is saved for every page, so its case runs last.
  it.layer(SessionLayer({ script: JSON.stringify([{ text: ['Hi, here is the answer.'] }]) }), {
    excludeTestServices: true,
    timeout: '90 seconds',
  })(it => {
    it.effect(
      'a new thread keeps its folder chip in the start bar at every width, a phone cuts the model’s name and a pane under 22rem draws its short name',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* DevSession
          yield* prepare(paths)
          const wide = yield* open(desktop)
          yield* seeVisible(wide, '[data-project-chip]', 20_000)
          // A new thread's ⋯ with nothing in it is not drawn (owner, 2026-12-16).
          yield* Effect.promise(() => wide.locator('[data-project-chip]').first().waitFor({ state: 'visible', timeout: 20_000 }))
          assert.strictEqual(yield* Effect.promise(() => wide.locator('[id$="composer-more"]').count()), 0, 'no empty ⋯')

          // A pane under 22rem on a desk, as a thread docked in a side column: the short name takes over, drawn whole.
          yield* Effect.promise(() => wide.addStyleTag({ content: '[data-part="composer-card"] { width: 340px }' }))
          const short = wide.locator('[data-part="chip-short"]').first()
          yield* Effect.promise(() => short.waitFor({ state: 'visible', timeout: 20_000 }))
          assert.isFalse(yield* shown(wide, '[data-part="chip-label"]'), 'the short name replaces the long one')
          assert.isAtLeast((yield* Effect.promise(() => short.innerText())).replace('…', '').length, 2, 'the model chip keeps a name, not one letter')
          assert.isTrue(
            yield* Effect.promise(() => short.evaluate(element => element.scrollWidth <= element.clientWidth)),
            'the short name is drawn whole beside the plugins’ chips',
          )

          for (const [viewport, name] of [
            [tight, 'tight'],
            [phone, 'phone'],
          ] as const) {
            const page = yield* open(viewport)
            yield* seeVisible(page, '[data-part="composer-bar"]', 20_000)
            yield* Effect.promise(() => page.locator('[data-project-chip]').first().waitFor({ state: 'attached', timeout: 20_000 }))
            const folded = !(yield* shown(page, '[data-project-chip]'))
            assert.isFalse(folded, `${name}: the start bar keeps the folder chip in sight`)
            // The model chip draws once the models load, after the folder chip: read it only once it is there. A phone cuts the
            // model's own name, at any width, and never down to one letter (f9060bdbd6a).
            const named = page.locator('[data-part="chip-label"]').first()
            yield* Effect.promise(() => named.waitFor({ state: 'visible', timeout: 20_000 }))
            assert.isFalse(yield* shown(page, '[data-part="chip-short"]'), `${name}: a phone draws no second, short name`)
            const label = yield* Effect.promise(() => named.boundingBox())
            assert.isAtLeast(label?.width ?? 0, 40, `${name}: the model chip keeps a name, not one letter`)
            const bar = yield* Effect.promise(() => page.locator('[data-part="composer-bar"]').first().boundingBox())
            assert.isAtMost(bar?.height ?? 0, 56, `${name}: one row, Send stays beside the model`)
            yield* paths.shoot(page, `small-r13/composer-${name}-01-bar.png`)
            if (viewport !== tight) continue
            yield* Effect.promise(() => page.locator('[data-part="start-bar-row"] [data-project-chip]').click())
            yield* seeVisible(page, '[data-project-picker="choose"]')
            yield* paths.shoot(page, `small-r13/composer-${name}-03-folder.png`)
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: three viewports.
      120_000,
    )

    it.effect(
      'web.fontSize sizes the timeline and the composer from a live Settings preview, and nothing else',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* DevSession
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
      // Justified: a turn, a Settings save and a second page.
      120_000,
    )
  })
})
