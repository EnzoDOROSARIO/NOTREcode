import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { click, fill, openMenu, openSession, openSettings, platform, seeVisible, settingsTab, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * An item's history on the real board (plans/work/backlog-versions.md): the app a person opens, its own store and its own
 * operations. What the scene viewer cannot prove: a long text read back from the store, a layout that survives a reload,
 * and a restore that really writes. How it looks is `backlog-history.system.test.ts`.
 */

/** A description longer than `ItemVersions.inlineLimit`, so its row carries the size until a person asks for the text. */
const longBefore = Array.from({ length: 14 }, (_, index) => `Line ${String(index + 1)} of the description a person wrote.`).join('\n')
const longAfter = `${longBefore}\nA line an edit added.`

const title = 'Open a scene by its URL in the viewer'
const earlier = 'Scene viewer'

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }

/** The plugin is off on a fresh installation: Settings › Plugins turns it on, as a person does. */
const enable = (page: Page) =>
  Effect.gen(function* () {
    yield* openSettings(page, viewport)
    yield* settingsTab(page, 'Plugins')
    yield* fill(page, '#plugin-search', 'backlog')
    yield* Effect.promise(() => page.locator('#plugin-toggle-backlog').click())
    yield* Effect.promise(() => page.locator('#plugin-list li[data-plugin="backlog"][data-status="enabled"]').waitFor({ state: 'attached', timeout: 10_000 }))
    yield* Effect.promise(() => page.keyboard.press('Escape'))
  })

/** The board, from the menu: the panel is drawn in the layout, beside the app's own chrome. */
const board = (page: Page) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* click(page, 'button', 'Board')
    yield* seeVisible(page, '#backlog')
  })

/** The row of one kind of change, by its words. */
const version = (page: Page, words: string) => page.locator('button[id^="backlog-version-"]').filter({ hasText: words }).first()

/** The item's page, from the board already on screen. */
const openedItem = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator(`#backlog-column-doing button[id^="backlog-card-"]:has-text("${title}")`).first().click())
    yield* seeVisible(page, '#backlog-sheet[data-open="page"] #backlog-history')
  })

describe('web: an item’s history, from the real board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a long description reads back from the store, the layout a person picked survives a reload, and Restore writes the earlier title',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* openSession(JSON.stringify([]), { env: { NOTRECODE_WEB_OWNER: '1' } })
          const page = yield* open(viewport)
          yield* enable(page)
          const created = yield* invoke('backlog.create', { title: earlier, body: longBefore })
          // The operation answers with JSON: decode the one field the rest of the writes need, never assert its shape.
          const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(created)
          yield* invoke('backlog.update', { id, title })
          yield* invoke('backlog.update', { id, body: longAfter })
          yield* invoke('backlog.move', { id, status: 'doing' })

          yield* board(page)
          yield* openedItem(page)
          yield* seeVisible(page, '#backlog-history[data-layout="reader"]')
          yield* Effect.promise(() => version(page, 'Description').click())
          yield* Effect.promise(() => page.locator('[data-change="added"]').filter({ hasText: 'A line an edit added.' }).waitFor({ timeout: 10_000 }))

          yield* Effect.promise(() => page.locator('#backlog-history-layout').click())
          yield* seeVisible(page, '#backlog-history[data-layout="inline"]')
          // The layout turns at once; the address takes the pick a moment later. A reload before that reads the old one.
          yield* Effect.promise(() => page.waitForURL(/\.history=inline(&|$)/, { timeout: 5_000 }))
          yield* Effect.promise(() => page.reload())
          // The address names the board's panel, so the reload brings the board back by itself. Opening it from the menu
          // again raced that: once the board is back, "Board" names two buttons, and the press fails or opens another panel.
          yield* seeVisible(page, '#backlog', 15_000)
          yield* openedItem(page)
          yield* seeVisible(page, '#backlog-history[data-layout="inline"]')

          yield* Effect.promise(() => version(page, 'Title').click())
          yield* Effect.promise(() => page.locator('[id^="backlog-restore-"][id$="-title"]').click())
          yield* Effect.promise(() => page.locator('#backlog-sheet-title').filter({ hasText: earlier }).waitFor({ timeout: 10_000 }))
          assert.include(yield* Effect.promise(() => page.locator('#backlog-history').innerText()), '5 versions', 'a restore is a new version')
        }),
      120_000, // one dev server and Chromium
    )
  })
})
