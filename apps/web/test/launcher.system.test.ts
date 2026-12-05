import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The new tab's launcher on a phone (owner round 8, item 6): the palette opens it like any view, its list stacks in one
 * column of 44 px rows, and a pick opens that view in its place. The desktop `+` is proven in `tab-strip.system.test.ts`.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

const paletteRow = (page: Page, query: string, value: string) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)
    return selector
  })

describe('new tab launcher', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from the palette on a phone, stacks its views in one column of 44 px rows, and a pick opens the view',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const page = yield* open(phone)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          const row = yield* paletteRow(page, 'Open New tab', 'action:panel.open:launcher')
          yield* Effect.promise(() => page.locator(row).first().click())
          yield* seeVisible(page, '[data-launcher] [data-launcher-view="activity"]', 60_000)
          const rows = yield* Effect.promise(() =>
            page.locator('[data-launcher] [data-launcher-view]').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect())),
          )
          assert.isAbove(rows.length, 5)
          assert.isAtLeast(Math.min(...rows.map(box => box.height)), 44, 'every view is a 44 px target')
          assert.strictEqual(new Set(rows.map(box => Math.round(box.left))).size, 1, 'one column')
          yield* paths.shoot(page, 'tabs/phone-tabs-01b-launcher.png')
          yield* Effect.promise(() => page.locator('[data-launcher] [data-launcher-view="activity"]').click())
          yield* Effect.promise(() => page.locator('[data-launcher]').waitFor({ state: 'detached', timeout: 10_000 }))

          // A laptop: New thread and New project lead (VS Code's empty editor group, Arc's new tab), and New project opens
          // a new thread's page in the launcher's place on its Clone a repository… form.
          const desktop = yield* open({ name: 'desktop', width: 1280, height: 800, colorScheme: 'light' })
          yield* seeAttached(desktop, '#connection[data-status="connected"]')
          const desktopRow = yield* paletteRow(desktop, 'Open New tab', 'action:panel.open:launcher')
          yield* Effect.promise(() => desktop.locator(desktopRow).first().click())
          yield* seeVisible(desktop, '[data-launcher] [data-launcher-view="activity"]', 60_000)
          const firstTwo = yield* Effect.promise(() =>
            desktop.locator('[data-launcher] button').evaluateAll(buttons => buttons.slice(0, 2).map(button => button.textContent ?? '')),
          )
          assert.match(firstTwo[0] ?? '', /^New thread/)
          assert.match(firstTwo[1] ?? '', /^New project/)
          yield* paths.shoot(desktop, 'tabs/desktop-launcher-start.png')
          yield* Effect.promise(() => desktop.locator('[data-launcher-start="project"]').click())
          yield* seeVisible(desktop, '[data-clone-source]', 30_000)
          yield* paths.shoot(desktop, 'tabs/desktop-launcher-new-project.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
