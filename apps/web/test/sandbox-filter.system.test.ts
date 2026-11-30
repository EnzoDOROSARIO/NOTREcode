import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'

/**
 * The viewer's two ways of not being a dead end (`plans/sandbox.md` §4.5, §5B): a phone page crops to the scene it names,
 * so the list of every declared scene is off the page and the page has to keep a control that opens it — locally, so the
 * link a person shared still names the scene — and a filter types over a mounted scene, so the rows have to follow the
 * keystroke while the input, its focus and the mounted island stay the ones the person already has.
 *
 * Both are the page's own state: the link is the scene, and the list and the filter are the person's, replaced only when
 * the scene changes.
 */

/** One page at a viewport, with the page errors it reported: a viewer that throws is a broken page, not a slow one. */
interface OpenedPage {
  readonly page: Page
  readonly errors: ReadonlyArray<string>
}

const openPage = (
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  viewport: { readonly width: number; readonly height: number },
): Effect.Effect<OpenedPage> =>
  Effect.promise(async () => {
    const errors: Array<string> = []
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce', colorScheme: 'dark' })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url)
    return { page, errors }
  })

/** How many rows a selector finds: what a filter leaves behind, and what the list brings back. */
const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

describe('the scene viewer’s way out', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'keeps a phone scene link navigable: a 44-px Back to scenes target opens the list without touching the link, and a row closes it',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          const { page, errors } = yield* Effect.acquireRelease(
            openPage(browser, `${pages.url}/?scene=backlog-phone&viewport=390&scheme=dark`, { width: 390, height: 844 }),
            (opened: OpenedPage) => Effect.promise(() => opened.page.close()),
          )
          yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 0 }))
          // A 390 scene link is the island alone: the list is off the page, so the page owes the person a way to it.
          assert.isFalse(yield* Effect.promise(() => page.locator('#viewer-list').isVisible()), 'a phone scene link draws the scene, not the list')
          const box = yield* Effect.promise(() => page.locator('#scene-back').boundingBox())
          if (box === null) return yield* Effect.die(new Error('the phone page kept no Back to scenes target: the list is a dead end'))
          assert.isAtLeast(box.height, 44, `the Back to scenes target is ${box.height} px tall, a phone-sized 44`)
          const link = page.url()
          yield* Effect.promise(() => page.locator('#scene-back').click())
          yield* Effect.promise(() => page.locator('#viewer-list').waitFor({ state: 'visible' }))
          assert.isAbove(yield* count(page, '#viewer-list [data-scene-id]'), 0, 'the list is back, with rows to choose from')
          assert.strictEqual(
            page.url(),
            link,
            'opening the list is the page’s own state: the link still names the scene, so a reload and a shared link draw it',
          )
          assert.isFalse(
            yield* Effect.promise(() => page.locator('#scene-back').isVisible()),
            'the list is on the screen, so the way back to it is not drawn over it',
          )
          // A row is the way back to a scene: the list closes and the scene it names is the page again.
          yield* Effect.promise(() => page.locator('#viewer-list [data-scene-id="backlog-phone"]').click())
          yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 0 }))
          assert.isFalse(yield* Effect.promise(() => page.locator('#viewer-list').isVisible()), 'choosing a scene closes the list')
          assert.isTrue(yield* Effect.promise(() => page.locator('#scene-back').isVisible()), 'the scene is the page again, so the way to the list is too')
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )

    it.effect(
      'a filter redraws only the rows: a no-match query empties them while the input keeps its focus and the scene its mount, and clearing brings them back',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          const { page, errors } = yield* Effect.acquireRelease(
            openPage(browser, `${pages.url}/?scene=health-populated&viewport=1280&scheme=dark`, { width: 1280, height: 800 }),
            (opened: OpenedPage) => Effect.promise(() => opened.page.close()),
          )
          yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 0 }))
          const listed = yield* count(page, '#viewer-list [data-scene-id]')
          assert.isAbove(listed, 1, 'the list holds every declared scene before the filter runs')
          // The island this page mounted, marked here: a keystroke that redrew it would lose the mark.
          yield* Effect.promise(() => page.locator('#scene-frame [data-scene-island]').evaluate(island => island.setAttribute('data-kept-mount', 'yes')))
          yield* Effect.promise(() => page.locator('#scene-search').click())
          yield* Effect.promise(() => page.keyboard.type('zzz-no-such-scene'))
          assert.strictEqual(yield* count(page, '#viewer-list [data-scene-id]'), 0, 'a query nothing matches leaves no rows')
          assert.isTrue(yield* Effect.promise(() => page.locator('#scene-search-empty').isVisible()), 'the empty list says what to do: clear the filter')
          assert.strictEqual(
            yield* Effect.promise(() => page.evaluate(() => document.activeElement?.id)),
            'scene-search',
            'the filter still has the cursor: typing never replaces the input it typed into',
          )
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('#scene-frame').getAttribute('data-scene-mount')),
            'mounted',
            'the scene is still the one the page mounted',
          )
          assert.strictEqual(
            yield* count(page, '#scene-frame [data-scene-island][data-kept-mount="yes"]'),
            1,
            'the mounted island is the one from before the keystroke: a filter redraws the rows, not the scene',
          )
          // Clearing the filter restores every row, and the scene is still the mount it was.
          yield* Effect.promise(() => page.locator('#scene-search').fill(''))
          assert.strictEqual(yield* count(page, '#viewer-list [data-scene-id]'), listed, 'clearing the filter brings every row back')
          assert.isFalse(yield* Effect.promise(() => page.locator('#scene-search-empty').isVisible()), 'no row is missing any more, so nothing says one is')
          assert.strictEqual(
            yield* count(page, '#scene-frame [data-scene-island][data-kept-mount="yes"]'),
            1,
            'the scene kept its mount across the filter and its clearing',
          )
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )
  })
})
