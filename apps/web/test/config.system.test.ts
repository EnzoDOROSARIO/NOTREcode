import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { click, count, fill, openSession, platform, seeAttached, seeText, text, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const phone = (viewport: Viewport) => viewport.width < 768

const row = (key: string) => `li[data-key="${key}"]`

/** Leaves the field, so the browser fires `change` and the view commits the value. */
const commit = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).blur())

describe('Settings > General', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'edits a setting from its Schema form, filters non-defaults, resets it, and round-trips an export through import',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `config-${viewport.name}-${name}.png`)
            if (phone(viewport)) yield* click(page, 'button', 'Threads')
            yield* click(page, 'button', 'Settings')
            yield* seeText(page, '#config-count', 'settings')
            yield* seeAttached(page, `${row('runs.pollIntervalMillis')}[data-modified="false"]`)
            yield* shoot('01-general')

            // A number field from the Schema: committed on change, written by config.set, marked modified with its source.
            yield* fill(page, '#setting-runs-pollIntervalMillis', '250')
            yield* commit(page, '#setting-runs-pollIntervalMillis')
            yield* seeText(page, '#config-notice', 'Saved runs.pollIntervalMillis')
            yield* seeAttached(page, `${row('runs.pollIntervalMillis')}[data-modified="true"]`)
            yield* seeText(page, row('runs.pollIntervalMillis'), 'Modified · installation')

            // A refused value says why under its row and writes nothing.
            yield* fill(page, '#setting-runs-pollIntervalMillis', '1')
            yield* commit(page, '#setting-runs-pollIntervalMillis')
            yield* seeAttached(page, `${row('runs.pollIntervalMillis')} [role="alert"]`)

            // Modified: only what differs from the defaults (the dev config sets the server and approvals too).
            yield* Effect.promise(() => page.getByLabel('Modified', { exact: true }).check())
            yield* Effect.promise(() => page.locator(row('trust.reaskOnChange')).waitFor({ state: 'detached', timeout: 0 }))
            assert.strictEqual(yield* count(page, row('runs.pollIntervalMillis'), ''), 1)
            yield* fill(page, '#config-search', 'poll')
            yield* seeText(page, '#config-count', '1 of')
            yield* shoot('02-modified')

            // Export, then import the share string: the preview shows the changes, Apply writes them.
            yield* click(page, 'button', 'Export')
            yield* seeAttached(page, '#config-exported')
            const exported = yield* Effect.promise(() => page.locator('#config-exported').inputValue())
            assert.isTrue(exported.startsWith('mao1.'), exported.slice(0, 20))

            yield* click(page, 'button', 'Reset runs.pollIntervalMillis to default')
            yield* seeText(page, '#config-notice', 'Reset runs.pollIntervalMillis')
            yield* seeText(page, '#config-count', '0 of')

            yield* fill(page, '#config-import', exported)
            yield* click(page, 'button', 'Preview import')
            yield* seeText(page, '#config-preview-changes', 'set runs.pollIntervalMillis = 250')
            yield* seeText(page, '#config-import-hint', 'Nothing was written')
            yield* shoot('03-import-preview')
            yield* click(page, 'button', 'Apply import')
            yield* seeText(page, '#config-import-hint', 'Wrote')
            yield* seeText(page, '#config-count', '1 of')
            assert.include(yield* text(page, row('runs.pollIntervalMillis')), 'Modified · installation')
            // The next viewport starts from the defaults again.
            yield* click(page, 'button', 'Reset runs.pollIntervalMillis to default')
            yield* seeText(page, '#config-count', '0 of')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process (runtime + SQLite + Vite) and one Chromium; every wait is a DOM signal, so this deadline only
      // bounds a hung run.
      30_000,
    )
  })
})
