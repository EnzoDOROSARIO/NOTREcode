import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * DSH's sidebar head (owner rounds 4 and 9): New thread opens a tab of its own, once; Back from a thread to the
 * new-thread page shows that page again in the tab and Forward the thread; the head hides and shows the sidebar and
 * keeps its Back, Forward, New thread and palette while it is folded. The widths, fills and places of the head and the
 * column are measured in `menu-boxes`.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const group = ['history-back', 'history-forward', 'sidebar-new-thread', 'sidebar-palette']
const tabs = '[data-wb-center] [data-wb-strip] [data-wb-tab]'
const shown = '[data-wb-center] [role="tabpanel"]:visible'

const threadOf = (page: Page) => new URL(page.url()).searchParams.get('thread') ?? ''
const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())
const tabTitles = (page: Page) => Effect.promise(() => page.locator(tabs).evaluateAll(found => found.map(tab => tab.textContent?.trim() ?? '')))

/** The tab on screen carries `title`: the page followed the step. */
const seeTab = (page: Page, title: string) =>
  Effect.promise(() => page.locator('[data-wb-center] [role="tab"][aria-selected="true"]', { hasText: title }).first().waitFor({ timeout: 10_000 }))

const send = (page: Page, text: string, answer: string) =>
  Effect.gen(function* () {
    yield* fill(page, `${shown} #message-draft`, text)
    yield* press(page, `${shown} #message-draft`, 'Enter')
    yield* seeText(page, `${shown} #messages`, answer)
  })

describe("web: DSH's sidebar head", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens one new tab, goes back to the new-thread page and forward again, and hides and shows the sidebar',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openLiveSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          const page = yield* open(desktop)
          yield* seeAttached(page, '[data-sidebar-top]')
          for (const id of ['sidebar-toggle', ...group])
            assert.isNotNull(yield* Effect.promise(() => page.locator(`#${id}`).getAttribute('data-tip')), `#${id} names itself in a tip`)

          yield* send(page, 'Thread one', 'First answer.')
          const first = threadOf(page)
          const before = (yield* tabTitles(page)).length

          // New thread: a tab of its own, the thread keeps its own; pressed again on the new-thread page it adds none.
          yield* click(page, '#sidebar-new-thread')
          yield* seeTab(page, 'New thread')
          assert.strictEqual((yield* tabTitles(page)).length, before + 1)
          assert.include(yield* tabTitles(page), 'Thread one', 'the thread keeps its tab')
          yield* click(page, '#sidebar-new-thread')
          assert.strictEqual((yield* tabTitles(page)).length, before + 1, 'empty tabs do not stack')

          // The new tab becomes a thread; Back shows the new-thread page in it again, Forward the thread.
          yield* send(page, 'Thread two', 'Second answer.')
          const second = threadOf(page)
          assert.notStrictEqual(first, second)
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-desktop.png')
          yield* click(page, '#history-back')
          yield* seeTab(page, 'New thread')
          assert.strictEqual(threadOf(page), '', 'the address names no thread')
          assert.strictEqual(yield* Effect.promise(() => page.locator(shown).getByText('Second answer.').count()), 0)
          yield* paths.shoot(page, 'web-thread-ux/back-to-new-thread.png')
          yield* click(page, '#history-forward')
          yield* seeText(page, `${shown} #messages`, 'Second answer.')
          assert.strictEqual(threadOf(page), second, 'Forward names the second thread')

          // Hide: the thread column goes, the rail and the head's Show stay; Show brings the column back.
          yield* click(page, '#sidebar-toggle')
          yield* Effect.promise(() => page.locator('[data-wb-dock="left"]').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* seeAttached(page, '[data-wb-rail="left"]')
          yield* seeAttached(page, '[data-sidebar-lead]')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#sidebar-toggle').getAttribute('aria-label')), 'Show the sidebar')
          for (const id of group) yield* seeAttached(page, `#${id}`)
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-folded-desktop.png')
          yield* click(page, '#sidebar-toggle')
          yield* seeAttached(page, '[data-wb-dock="left"]')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
