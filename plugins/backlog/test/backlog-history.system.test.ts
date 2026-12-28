import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, Option, Path, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { sceneCapture, writeScreenshotReported } from '@notrecode/web-plugin/testing'

/**
 * An item's history on its page (plans/work/backlog-versions.md, VISION §8 line 28, ask00043) in a browser: the list beside
 * the picked version, the version under its row when the `historyLayout` setting says inline, and on a phone the list, then
 * the version, then back. The page is the scene viewer (`node --run sandbox`) on invented items, with the clock stopped on
 * the fixtures' own day; `NOTRECODE_SCREENSHOTS=1` keeps the pictures of both layouts at 1280 and 390, light and dark.
 */

const startViewer = () =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(globalThis.process.execPath, ['apps/web/sandbox/main.ts'], {
      cwd: `${import.meta.dirname}/../../..`,
      extendEnv: true,
    })
    yield* child.stderr.pipe(Stream.decodeText, Stream.runForEach(Console.error), Effect.forkScoped)
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('ui scenes viewer: ')),
      Stream.runHead,
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`the scene viewer exited with ${yield* child.exitCode} before printing its address`))

    return line.value.slice('ui scenes viewer: '.length).trim()
  })

/** The scenes' own day (`plugins/backlog/ui/scenes.ts`), so the rows read Today and Yesterday on any day. */
const now = 1_766_000_000_000

type Browser = Awaited<ReturnType<typeof chromium.launch>>
type Screen = { readonly viewport: '1280' | '390'; readonly scheme: 'light' | 'dark' }

/** One scene with its history at the top of the window. */
const opened = (browser: Browser, url: string, scene: string, screen: Screen) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const page = await browser.newPage({
        viewport: screen.viewport === '1280' ? { width: 1280, height: 800 } : { width: 390, height: 844 },
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        locale: 'en-US',
      })
      await page.clock.setFixedTime(now)
      await page.goto(`${url}/?scene=${scene}&viewport=${screen.viewport}&scheme=${screen.scheme}`)
      await page.locator('#backlog-history').waitFor({ timeout: 15_000 })
      await toTop(page)
      return page
    }),
    page => Effect.promise(() => page.close()),
  )

/** Under the page's own sticky head, which `scrollIntoView` does not know of. */
const toTop = (page: Page) =>
  page.locator('#backlog-history').evaluate(node => {
    node.style.scrollMarginTop = '88px'
    node.scrollIntoView({ block: 'start' })
  })

/** The scene alone in the window, without the viewer's own list and buttons, for a picture. */
const alone =
  '#scene-frame { position: fixed; inset: 0; z-index: 99; inline-size: 100vw; max-inline-size: none; block-size: 100dvh; padding: 0; border: 0; border-radius: 0; } #scene-nav { display: none !important; }'

const press = (page: Page, id: string) => Effect.promise(() => page.locator(`#${id}`).click())
const shows = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ timeout: 10_000 }))
const visible = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().isVisible())
const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())
const box = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(node => {
        const { left, right, top, height, width } = node.getBoundingClientRect()
        return { left, right, top, height, width }
      }),
  )
const focused = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.id ?? ''))
const focusOn = (page: Page, id: string) => Effect.promise(() => page.waitForFunction(target => document.activeElement?.id === target, id, { timeout: 10_000 }))

const longRead = '[data-version="v11"] [data-change="added"]'

/** What the window shows, kept next to the backlog's other pictures under `NOTRECODE_SCREENSHOTS=1`. */
const shoot = (page: Page, screen: Screen, name: string) =>
  Effect.gen(function* () {
    if (globalThis.process?.env.NOTRECODE_SCREENSHOTS !== '1') return
    const path = yield* Path.Path
    const size = screen.viewport === '1280' ? 'desktop' : 'phone'
    const file = path.join(import.meta.dirname, '..', 'artifacts', `backlog-history-${name}-${size}-${screen.scheme}.webp`)
    yield* Effect.promise(() => page.addStyleTag({ content: alone }))
    yield* Effect.promise(() => toTop(page))
    // The window itself: at 390 the viewer's own capture draws the whole island, not what a phone shows.
    yield* writeScreenshotReported({ file, bytes: yield* sceneCapture.capturePicture(page, '1280') })
  })

const pictures = (browser: Browser, url: string, screen: Screen) =>
  Effect.gen(function* () {
    const phone = screen.viewport === '390'
    const reader = yield* opened(browser, url, 'backlog-history', screen)
    if (phone) {
      yield* shoot(reader, screen, 'reader-list')
      yield* press(reader, 'backlog-version-v12')
    }
    yield* shoot(reader, screen, 'reader-status')
    if (phone) yield* press(reader, 'backlog-history-back')
    yield* press(reader, 'backlog-version-v11')
    yield* shows(reader, longRead)
    yield* shoot(reader, screen, 'reader-text')
    const inline = yield* opened(browser, url, 'backlog-history-inline', screen)
    yield* press(inline, 'backlog-version-v12')
    yield* shoot(inline, screen, 'inline-status')
    yield* press(inline, 'backlog-version-v12')
    yield* press(inline, 'backlog-version-v11')
    yield* shows(inline, longRead)
    yield* shoot(inline, screen, 'inline-text')
    const one = yield* opened(browser, url, 'backlog-history-one', screen)
    yield* shoot(one, screen, 'one')
  }).pipe(Effect.scoped)

const screens: ReadonlyArray<Screen> = [
  { viewport: '1280', scheme: 'light' },
  { viewport: '1280', scheme: 'dark' },
  { viewport: '390', scheme: 'light' },
  { viewport: '390', scheme: 'dark' },
]

/** The page never pans sideways. */
const fits = (page: Page) => Effect.promise(() => page.locator('#backlog-sheet').evaluate(node => node.scrollWidth <= node.clientWidth + 1))

describe('an item page shows its history, and puts a version back', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'the version opens beside the list, or under its row by the setting; a phone goes list, version, back; Restore says what Linear is sent and works from the keyboard',
      () =>
        Effect.gen(function* () {
          const url = yield* startViewer()
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          yield* Effect.forEach(screens, screen => pictures(browser, url, screen), { discard: true })

          // 1280 px, the default: the newest version is already open, at the right of the list.
          const desktop = yield* opened(browser, url, 'backlog-history', { viewport: '1280', scheme: 'light' })
          assert.include(yield* text(desktop, '#backlog-history'), '12 versions')
          const list = yield* box(desktop, '#backlog-version-v12')
          const side = yield* box(desktop, '#backlog-history-reader')
          assert.isAtLeast(side.left, list.right, 'the version is beside the list, not under it')
          assert.include(yield* text(desktop, '[data-version="v12"]'), 'Restore Review')
          assert.strictEqual(yield* text(desktop, '#backlog-push-v12-status'), 'Also reopens TRAIL-42 on Linear at the next sync.')
          assert.isFalse(yield* visible(desktop, '#backlog-history-back'), 'both columns fit, so there is no way back to offer')
          assert.isTrue(yield* fits(desktop))

          // The keyboard: Enter on a row opens it, Enter on its button puts the field back, and the page says so.
          yield* Effect.promise(() => desktop.locator('#backlog-version-v11').focus())
          yield* Effect.promise(() => desktop.keyboard.press('Enter'))
          yield* shows(desktop, longRead)
          assert.include(yield* text(desktop, longRead), 'Keep saved maps until the walker removes them.')
          yield* Effect.promise(() => desktop.locator('#backlog-version-v12').focus())
          yield* Effect.promise(() => desktop.keyboard.press('Enter'))
          yield* Effect.promise(() => desktop.locator('#backlog-restore-v12-status').focus())
          yield* Effect.promise(() => desktop.keyboard.press('Enter'))
          yield* shows(desktop, '#backlog-report')

          // The icon switches this panel in place, and back.
          yield* press(desktop, 'backlog-history-layout')
          yield* shows(desktop, '#backlog-history[data-layout="inline"]')
          yield* press(desktop, 'backlog-history-layout')
          yield* shows(desktop, '#backlog-history[data-layout="reader"]')

          // 390 px: the list, then the version alone, then the list again with the caret where it was.
          const phone = yield* opened(browser, url, 'backlog-history', { viewport: '390', scheme: 'light' })
          assert.isFalse(yield* visible(phone, '#backlog-history-reader'), 'the list comes first')
          assert.isAtLeast((yield* box(phone, '#backlog-version-v11')).height, 44)
          yield* press(phone, 'backlog-version-v11')
          yield* shows(phone, longRead)
          assert.isFalse(yield* visible(phone, '#backlog-version-v11'), 'the version covers the list')
          assert.isAtLeast((yield* box(phone, '#backlog-restore-v11-body')).height, 44)
          const back = yield* box(phone, '#backlog-history-back')
          assert.isAtLeast(Math.min(back.width, back.height), 44)
          assert.isTrue(yield* fits(phone))
          yield* press(phone, 'backlog-history-back')
          yield* shows(phone, '#backlog-version-v11')
          yield* focusOn(phone, 'backlog-version-v11')
          assert.strictEqual(yield* focused(phone), 'backlog-version-v11')

          // Inline, by the setting: the version is under its own row, on both sizes.
          for (const viewport of ['1280', '390'] as const) {
            const inline = yield* opened(browser, url, 'backlog-history-inline', { viewport, scheme: 'light' })
            yield* press(inline, 'backlog-version-v11')
            yield* shows(inline, longRead)
            const above = yield* box(inline, '#backlog-version-v11')
            const under = yield* box(inline, '[data-version="v11"]')
            const next = yield* box(inline, '#backlog-version-v10')
            assert.isTrue(above.top < under.top && under.top < next.top, `the version opens between its row and the next one at ${viewport}`)
            assert.isTrue(yield* fits(inline))
          }

          const one = yield* opened(browser, url, 'backlog-history-one', { viewport: '1280', scheme: 'light' })
          assert.include(yield* text(one, '#backlog-history'), 'This is the only version.')
        }),
      180_000, // builds the scene viewer, then drives Chromium at two sizes and two schemes
    )
  })
})
