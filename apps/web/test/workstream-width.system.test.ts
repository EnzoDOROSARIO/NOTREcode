import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'

/**
 * The Workstreams list follows its page column, not a cap inside it (owner round D8, item 1): the shared width handle
 * owns how wide a panel page is (`web.documentWidth`, or the page's own default), so an inner `max-width` here made
 * widening the page leave the rows at 880 px. This drives the real panel and its real stylesheet in the scene viewer,
 * where the page is wider than that old lane.
 */

const opened = (url: string, viewport: { readonly width: number; readonly height: number }) =>
  Effect.gen(function* () {
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch()),
      closed => Effect.promise(() => closed.close()),
    )
    const page = yield* Effect.promise(() => browser.newPage({ viewport, reducedMotion: 'reduce', colorScheme: 'light' }))
    const errors: Array<string> = []
    page.on('pageerror', error => errors.push(error.message))
    yield* Effect.promise(() => page.goto(url))
    yield* Effect.promise(() => page.locator('#scene-frame').waitFor({ state: 'attached', timeout: 60_000 }))
    yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 60_000 }))
    yield* Effect.promise(() => page.locator('#scene-frame [data-work-body="list"]').first().waitFor({ state: 'visible', timeout: 30_000 }))

    return { page, errors }
  })

/** The list's width and the page column's content width beside it: equal when nothing inside the page caps it. */
const widths = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const list = document.querySelector('#scene-frame [data-work-body="list"]')
      const pageElement = list?.closest('[data-panel-page]')
      if (!(list instanceof HTMLElement) || !(pageElement instanceof HTMLElement)) return { list: 0, inner: 0 }
      const style = getComputedStyle(pageElement)
      return {
        list: list.getBoundingClientRect().width,
        inner: pageElement.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
      }
    }),
  )

describe('the Workstreams list width', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'fills the page column on a wide page instead of stopping at an inner lane',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const { page, errors } = yield* opened(`${pages.url}/?scene=workstream-work-populated&viewport=1600&scheme=light`, {
            width: 1600,
            height: 1000,
          })
          const wide = yield* widths(page)
          assert.ok(wide.inner > 880, `the scene's page column passes the old 880 px lane (${String(wide.inner)} px)`)
          assert.ok(Math.abs(wide.list - wide.inner) <= 1, `the list fills the page column (${String(wide.list)} of ${String(wide.inner)} px)`)
          assert.deepStrictEqual(errors, [])
        }),
      300_000,
    )
  })
})
