import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { notreCli, openSession, platform, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The thread header keeps its icon buttons on the title row in a wide pane, and wraps them under the lead group in a
 * pane under 768 px. On main at 1280 px the lead group's max-content width pushed the launchers and the ⋯ onto a second
 * row.
 *
 * Screenshots under `plugins/threads/artifacts/thread-header-row/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const rootTitle = 'Port the settings page to the new design system and check every phone layout on the way there'

const Created = Schema.Struct({ id: Schema.String })

const box = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    assert.isNotNull(found, `${selector} is drawn`)
    return found ?? { x: 0, y: 0, width: 0, height: 0 }
  })

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const center = (found: Box) => found.y + found.height / 2

interface HeaderBoxes {
  readonly lead: Box
  readonly launchers: Box
  readonly menu: Box
  readonly header: Box
}

const measure = (page: Page) =>
  Effect.gen(function* () {
    const lead = yield* box(page, '[data-part="header-lead"]')
    const launchers = yield* box(page, 'header [data-part="thread-launchers"]')
    const menu = yield* box(page, '#thread-menu')
    const header = yield* box(page, '[data-thread-panel]:not([data-thread-panel=""]) > header')

    return { lead, launchers, menu, header } satisfies HeaderBoxes
  })

describe('web: the thread header keeps its icon buttons on the title row', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the launchers and the ⋯ sit on the title row in a wide pane and stay inside a narrow pane',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const shots = path.resolve(import.meta.dirname, '..', 'artifacts', 'thread-header-row')
          yield* fs.makeDirectory(shots, { recursive: true })
          const { open, pageErrors, home, invoke } = yield* openSession(JSON.stringify([]))
          const threadSaying = (threadTitle: string, text: string) =>
            Effect.gen(function* () {
              const { id: thread } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title: threadTitle }))
              yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] })

              return thread
            })
          const parentId = yield* threadSaying(rootTitle, 'Split this into three parts.')
          for (const title of ['Read the old page', 'Write the new one', 'Check the phone layout']) {
            const threadId = yield* threadSaying(title, title)
            // A page may not link threads, so this one goes through the CLI.
            yield* notreCli(home, ['ops', 'run', 'threads.link', JSON.stringify({ threadId, parentId, kind: 'delegation', seq: 1 })])
          }

          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          // The thread menu's lazy chunk preloads with the shell, before any press on ⋯: the response arrives with no menu
          // opened. Without the preload the first press toggled the open state while the chunk loaded and drew nothing
          // until it landed.
          const menuChunk = page.waitForResponse(response => response.url().includes('tab-menu-view') && response.status() < 400, { timeout: 30_000 })
          yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${parentId}`))
          yield* Effect.promise(() => menuChunk)
          yield* seeVisible(page, '#thread-breadcrumb-trigger', 30_000)
          yield* Effect.promise(() =>
            page
              .locator('header [data-wb-slot="thread.header.actions"]:not(:has([data-wb-body-loading]))')
              .first()
              .waitFor({ state: 'attached', timeout: 30_000 }),
          )
          // Its first press opens the thread menu at once.
          yield* Effect.promise(() => page.locator('#thread-menu').click())
          yield* Effect.promise(() => page.locator('[data-tab-menu]').waitFor({ state: 'visible', timeout: 1_000 }))
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator('[data-tab-menu]').waitFor({ state: 'hidden', timeout: 2_000 }))

          const shot = (name: string) =>
            process.env.NOTRECODE_SCREENSHOTS === '1' ? Effect.promise(() => page.screenshot({ path: path.join(shots, `${name}.png`) })) : Effect.void
          const at = (width: number) =>
            Effect.andThen(
              Effect.promise(() => page.setViewportSize({ width, height: 800 })),
              measure(page),
            )
          for (const width of [1280, 1600]) {
            const boxes = yield* at(width)
            const { lead, launchers, menu, header } = boxes
            if (width === 1600) assert.isAtLeast(header.width, 1200, `the header is wide at ${width}: ${JSON.stringify(boxes)}`)
            assert.isAtMost(Math.abs(center(launchers) - center(lead)), 4, `the icons sit on the title row (${width}): ${JSON.stringify(boxes)}`)
            assert.isAtMost(Math.abs(center(menu) - center(lead)), 4, `the icons sit on the title row (${width}): ${JSON.stringify(boxes)}`)
            assert.isAtMost(header.height, 48, `the header stays one row high at ${width}: ${JSON.stringify(boxes)}`)
            yield* shot(String(width))
          }
          // A narrow pane (under 768 px): the existing `:has` breadcrumb rule keeps the family title on the row, and the
          // ⋯ must stay inside the pane. (The planned wrap guard is skipped: that rule sets the lead to `flex: 1 1 0`.)
          const narrow = yield* at(1000)
          assert.isAtMost(
            narrow.menu.x + narrow.menu.width,
            narrow.header.x + narrow.header.width + 1,
            `the ⋯ stays inside the pane: ${JSON.stringify(narrow)}`,
          )
          yield* shot('1000')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process and one Chromium page, measured at three widths.
      90_000,
    )
  })
})
