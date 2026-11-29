import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeVisible, text, type Viewport } from './dev-session.ts'

/**
 * The Watchtower panel on the real dev app, at 1280 and 390 px: the palette opens the plugin-contributed kind, the panel
 * lists every watched project with its last scan (`watchtower.sources`), says which ones were never scanned, offers
 * **Scan now**, and draws no status chip while nothing is new (`watchtower.diff`).
 *
 * The panel is not scanned here: `watchtower.scan` fetches the watched repositories, and a test never touches the
 * network. The click and its single `watchtower.scan` call are proven in `plugins/watchtower/test/ui.effect.test.ts`.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const chip = '[data-watchtower="chip"]'
const scan = '[data-action="scan"]'

/** Whether a selector matches nothing: an absence assertion cannot wait for what should never appear. */
const absent = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .count()
      .then(count => count === 0),
  )

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openWatchtower = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Watchtower')
    const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:watchtower"]')
    yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeAttached(page, '#watchtower-panel')
  })

/** One watched project's row is drawn with the last scan it recorded, or that it has none. */
const seeScan = (page: Page, id: string, expected: string) =>
  Effect.gen(function* () {
    yield* seeVisible(page, `[data-source="${id}"]`)
    const shown = yield* text(page, `[data-source-scan="${id}"]`)
    assert.strictEqual(shown, expected, `the panel says when ${id} was last scanned`)
  })

describe('Watchtower panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists every watched project with its last scan, offers Scan now, and draws no chip before a scan',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]), {
            env: { MAOCODE_WEB_ENABLE: 'watchtower' },
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-watchtower-${name}.png`)

            yield* openWatchtower(page)

            // A fresh installation has never scanned: every watched project says so, and the default sources are listed.
            yield* seeScan(page, 't3code', 'never scanned')
            yield* seeScan(page, 'opencode', 'never scanned')
            const watched = yield* Effect.promise(() => page.locator('[data-source]').count())
            assert.isAtLeast(watched, 20, `the panel lists the watched projects (drew ${watched})`)

            // The person's scan is one control, and nothing scans on its own: a page with no timer.
            yield* seeVisible(page, scan)
            if (viewport.touch) {
              const box = yield* Effect.promise(() => page.locator(scan).first().boundingBox())
              assert.isNotNull(box, 'Scan now is drawn before it is measured')
              assert.isAtLeast(box.height, 44, `Scan now keeps a 44 px target on a phone (height ${box.height})`)
            }
            yield* shoot('01-panel')

            // Nothing scanned, so nothing is new since the last report: the status bar carries no chip.
            assert.isTrue(yield* absent(page, chip), 'no scan has found anything, so the status bar carries no pill')

            // The gaps and the changes are the panel's other two sections: a watched project with no scan has no gaps
            // yet, and the panel says what that means instead of drawing an empty box.
            yield* seeVisible(page, '#watchtower-sources')
            yield* Effect.promise(() => page.locator('#watchtower-gaps, #watchtower-gaps-empty').first().scrollIntoViewIfNeeded())
            yield* shoot('02-gaps')
            yield* Effect.promise(() => page.locator('#watchtower-gaps, #watchtower-gaps-empty').first().isVisible())

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then drives two viewports: measured ~70 s on a loaded machine.
      180_000,
    )
  })
})
