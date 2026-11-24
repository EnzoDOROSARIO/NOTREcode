import { describe, expect, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Effect } from 'effect'
import { createServer } from 'vite'
import { demoViteConfig } from './demo/vite.ts'

const screenshots = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'
const artifacts = `${import.meta.dirname}/../artifacts`

const shoot = (page: Page, name: string) =>
  screenshots ? Effect.promise(() => page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true, animations: 'disabled' })) : Effect.void

/** The demo page on a real Vite dev server and Chromium, both closed with the test's scope. */
const session = Effect.gen(function* () {
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const created = await createServer({ ...demoViteConfig(`${import.meta.dirname}/demo`), server: { host: '127.0.0.1', port: 0 } })
      await created.listen()
      return created
    }),
    created => Effect.promise(() => created.close()),
  )
  const url = server.resolvedUrls?.local[0]
  if (url === undefined) return yield* Effect.die(new Error('the demo server did not report a URL'))
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => chromium.launch()),
    launched => Effect.promise(() => launched.close()),
  )
  return { url, browser }
})

const groups = (page: Page) => page.locator('[data-wb-group]')
const tabsOf = (page: Page, group: string) =>
  page.locator(`[data-wb-tabs="${group}"] [data-wb-tab]`).evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-wb-tab')))

/** A pointer drag the way a person does it: press, wait for the workbench to notice, move in steps, release. */
const drag = (page: Page, from: { x: number; y: number }, to: { x: number; y: number }, during: string) =>
  Effect.promise(async () => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.locator('[data-wb-root][data-gesture="pressed"], [data-wb-root][data-gesture="resizing"]').waitFor()
    await page.mouse.move(from.x + 8, from.y + 8, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.locator(during).waitFor()
    await page.mouse.up()
    await page.locator('[data-wb-root][data-gesture="idle"]').waitFor()
  })

const center = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    if (box === null) throw new Error(`${selector} is not drawn`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  })

describe('workbench demo', () => {
  // Boots Vite and Chromium and drives two viewports through real pointer drags; a few seconds on a loaded machine.
  it.live(
    'splits, drags a tab between groups, resizes, keeps two instances apart, restores after a reload, and switches panels on a phone',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { url, browser } = yield* session
          const context = yield* Effect.promise(() => browser.newContext({ viewport: { width: 1280, height: 800 } }))
          const page = yield* Effect.promise(() => context.newPage())
          const errors: Array<string> = []
          page.on('pageerror', error => errors.push(error.message))
          yield* Effect.promise(() => page.goto(url))

          // The default arrangement: Notes a + Counter on the left, Notes b on the right, both bodies loaded.
          yield* Effect.promise(() => page.locator('[data-wb-group]').nth(1).waitFor())
          yield* Effect.promise(() => page.locator('[data-notes="b"] textarea').waitFor())
          expect(yield* Effect.promise(() => groups(page).count())).toBe(2)
          yield* shoot(page, 'desktop-01-default')

          // Two instances of one kind keep their own state.
          yield* Effect.promise(() => page.locator('[data-wb-tab="p0"]').click())
          yield* Effect.promise(() => page.locator('[data-notes="a"] textarea').fill('alpha notes'))
          yield* Effect.promise(() => page.locator('[data-notes="b"] textarea').fill('beta notes'))
          expect(yield* Effect.promise(() => page.locator('[data-notes="a"] textarea').inputValue())).toBe('alpha notes')
          expect(yield* Effect.promise(() => page.locator('[data-notes="b"] textarea').inputValue())).toBe('beta notes')

          // Drag the Counter tab onto the bottom edge of the right group: a new group below it.
          const counter = yield* center(page, '[data-wb-tab="p2"]')
          const right = yield* center(page, '[data-wb-group="g4"] [data-wb-body]')
          yield* drag(page, counter, { x: right.x, y: right.box.y + right.box.height - 80 }, '[data-wb-overlay="bottom"]')
          expect(yield* Effect.promise(() => groups(page).count())).toBe(3)
          expect(yield* Effect.promise(() => page.locator('[data-wb-group]:has([data-wb-tab="p2"]) [data-wb-tab]').count())).toBe(1)
          yield* shoot(page, 'desktop-02-split')

          // Drag Notes a into the right group's tab strip: it merges there and the left group disappears.
          const notes = yield* center(page, '[data-wb-tab="p0"]')
          const strip = yield* center(page, '[data-wb-tabs="g4"]')
          yield* drag(page, notes, { x: strip.box.x + strip.box.width - 10, y: strip.y }, '[data-wb-tab][data-insert]')
          expect(yield* Effect.promise(() => tabsOf(page, 'g4'))).toEqual(['p3', 'p0'])
          expect(yield* Effect.promise(() => groups(page).count())).toBe(2)
          expect(yield* Effect.promise(() => page.locator('[data-notes="a"] textarea').inputValue())).toBe('alpha notes')

          // Resize the column split with the pointer, then with the keyboard.
          const splitter = page.locator('[data-wb-splitter]').first()
          const before = Number(yield* Effect.promise(() => splitter.getAttribute('aria-valuenow')))
          const handle = yield* center(page, '[data-wb-splitter]')
          yield* drag(page, handle, { x: handle.x, y: handle.y - 150 }, '[data-wb-splitter][data-active="true"]')
          yield* Effect.promise(() =>
            page.waitForFunction(previous => Number(document.querySelector('[data-wb-splitter]')?.getAttribute('aria-valuenow')) < previous, before),
          )
          const afterPointer = Number(yield* Effect.promise(() => splitter.getAttribute('aria-valuenow')))
          yield* Effect.promise(() => splitter.focus())
          yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          // Arrow keys move the boundary by 2 % of the branch; wait for the redraw rather than reading at once.
          yield* Effect.promise(() =>
            page.waitForFunction(previous => Number(document.querySelector('[data-wb-splitter]')?.getAttribute('aria-valuenow')) > previous, afterPointer),
          )
          yield* shoot(page, 'desktop-03-dragged-resized')

          // Reload: the arrangement and both notes come back from the saved document.
          yield* Effect.promise(() => page.locator('[data-wb-root][data-wb-saved="true"]').waitFor())
          expect(yield* Effect.promise(() => page.evaluate(() => localStorage.getItem('maocode.workbench.demo')))).toContain('beta notes')
          const arrangement = yield* Effect.promise(() =>
            page
              .locator('[data-wb-group]')
              .evaluateAll(all => all.map(group => [...group.querySelectorAll('[data-wb-tab]')].map(tab => tab.getAttribute('data-wb-tab')))),
          )
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-notes="a"] textarea').waitFor())
          yield* Effect.promise(() => page.waitForFunction(count => document.querySelectorAll('[data-wb-group]').length === count, arrangement.length))
          expect(
            yield* Effect.promise(() =>
              page
                .locator('[data-wb-group]')
                .evaluateAll(all => all.map(group => [...group.querySelectorAll('[data-wb-tab]')].map(tab => tab.getAttribute('data-wb-tab')))),
            ),
          ).toEqual(arrangement)
          expect(yield* Effect.promise(() => page.locator('[data-notes="a"] textarea').inputValue())).toBe('alpha notes')
          yield* shoot(page, 'desktop-04-restored')
          yield* Effect.promise(() => page.locator('[data-wb-tab="p3"]').click())
          expect(yield* Effect.promise(() => page.locator('[data-notes="b"] textarea').inputValue())).toBe('beta notes')

          // Phone: one panel at a time with a switcher; the desktop arrangement is kept underneath.
          yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
          yield* Effect.promise(() => page.locator('[data-wb-switcher]').waitFor())
          const switches = page.locator('[data-wb-switch]')
          expect(yield* Effect.promise(() => switches.count())).toBe(3)
          for (const height of yield* Effect.promise(() => switches.evaluateAll(all => all.map(element => element.getBoundingClientRect().height))))
            expect(height).toBeGreaterThanOrEqual(44)
          yield* shoot(page, 'phone-01-switcher')
          yield* Effect.promise(() => page.locator('[data-wb-switch="p3"]').click())
          expect(yield* Effect.promise(() => page.locator('[data-notes="b"] textarea').inputValue())).toBe('beta notes')
          yield* shoot(page, 'phone-02-notes')
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          yield* Effect.promise(() => page.waitForFunction(count => document.querySelectorAll('[data-wb-group]').length === count, arrangement.length))

          expect(errors).toEqual([])
        }),
      ),
    90_000,
  )
})
