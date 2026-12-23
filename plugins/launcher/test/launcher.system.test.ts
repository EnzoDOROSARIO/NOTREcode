import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, paletteRow, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The new tab's launcher on a phone (owner round 8, item 6): the palette opens it like any view, its list stacks in one
 * column of 44 px rows, and a pick opens that view in its place. The desktop `+` is proven in `tab-strip.system.test.ts`.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('new tab launcher', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from the palette on a phone, stacks its views in one column of 44 px rows, and a pick opens the view',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
          const page = yield* open(phone)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* paletteRow({ page, query: 'Open New tab', value: 'action:panel.open:launcher' })
          yield* seeVisible(page, '[data-launcher] [data-launcher-view="processes"]', 60_000)
          const rows = yield* Effect.promise(() =>
            page.locator('[data-launcher] [data-launcher-view]').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect())),
          )
          assert.isAbove(rows.length, 5)
          assert.isAtLeast(Math.min(...rows.map(box => box.height)), 44, 'every view is a 44 px target')
          assert.strictEqual(new Set(rows.map(box => Math.round(box.left))).size, 1, 'one column')
          yield* paths.shoot(page, 'tabs/phone-tabs-01b-launcher.png')
          yield* Effect.promise(() => page.locator('[data-launcher] [data-launcher-view="processes"]').click())
          yield* Effect.promise(() => page.locator('[data-launcher]').waitFor({ state: 'detached', timeout: 10_000 }))

          // A laptop: New thread and New project lead (VS Code's empty editor group, Arc's new tab), and New project opens
          // a new thread's page in the launcher's place on its Clone a repository… form.
          const desktop = yield* open({ name: 'desktop', width: 1280, height: 800, colorScheme: 'light' })
          yield* seeAttached(desktop, '#connection[data-status="connected"]')
          yield* paletteRow({ page: desktop, query: 'Open New tab', value: 'action:panel.open:launcher' })
          yield* seeVisible(desktop, '[data-launcher] [data-launcher-view="processes"]', 60_000)
          const firstTwo = yield* Effect.promise(() =>
            desktop.locator('[data-launcher] button').evaluateAll(buttons => buttons.slice(0, 2).map(button => button.textContent ?? '')),
          )
          assert.match(firstTwo[0] ?? '', /^New thread/)
          assert.match(firstTwo[1] ?? '', /^New project/)
          yield* paths.shoot(desktop, 'tabs/desktop-launcher-start.png')
          yield* Effect.promise(() => desktop.locator('[data-launcher-start="project"]').click())
          yield* seeVisible(desktop, '[data-clone-source]', 30_000)
          yield* paths.shoot(desktop, 'tabs/desktop-launcher-new-project.png')
          // Owner round 37 #7: Clone a repository… hangs from the folder chip; a press outside closes it and keeps the draft.
          const folderChip = desktop.locator('button[aria-label^="Folder:"]')
          const popup = yield* Effect.promise(() => desktop.locator('[data-clone-panel]').boundingBox())
          const chip = yield* Effect.promise(() => folderChip.boundingBox())
          assert.isAtMost((popup?.y ?? 0) + (popup?.height ?? 0), (chip?.y ?? 0) + 1, 'the popover sits on the folder chip')
          yield* Effect.promise(() => desktop.locator('[data-clone-source]').fill('effect-ts/effect'))
          yield* Effect.promise(() => desktop.mouse.click(1270, 120))
          yield* Effect.promise(() => desktop.locator('[data-clone-dialog]').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* Effect.promise(() => folderChip.click())
          yield* Effect.promise(() => desktop.getByRole('option', { name: 'Clone a repository…' }).click())
          yield* seeVisible(desktop, '[data-clone-source]', 10_000)
          assert.strictEqual(yield* Effect.promise(() => desktop.locator('[data-clone-source]').inputValue()), 'effect-ts/effect')
          // Back returns to the folder picker it came from (the add-flow council).
          yield* Effect.promise(() => desktop.locator('[data-clone-back]').click())
          yield* Effect.promise(() => desktop.locator('[data-clone-dialog]').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* seeVisible(desktop, '[role="option"]:has-text("Clone a repository…")', 10_000)
          // A phone draws the same panel as a bottom sheet.
          const sheet = yield* open(phone)
          yield* seeAttached(sheet, '#connection[data-status="connected"]')
          yield* paletteRow({ page: sheet, query: 'Clone a repository', value: 'action:composer.clone' })
          yield* seeVisible(sheet, '[data-clone-source]', 30_000)
          const bottom = yield* Effect.promise(() => sheet.locator('[data-clone-panel]').boundingBox())
          assert.approximately((bottom?.y ?? 0) + (bottom?.height ?? 0), phone.height, 1, 'a bottom sheet')
          yield* paths.shoot(sheet, 'tabs/phone-clone-sheet.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
