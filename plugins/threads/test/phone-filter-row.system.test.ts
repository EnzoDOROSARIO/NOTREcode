import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, openSession, openThreads, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A phone's one-tap filters over the thread list (idea from #136): a row of chips under the search that filters on a
 * tap, scrolls sideways, and pushes the first thread down by its own 44 px and nothing more. A wide page draws none.
 * Its scope, its All and its switch are `thread-list.effect.test.ts`'s; this holds what only a browser's layout can say.
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/phone-filter-row/`; the `-off` pictures are the list with
 * the row hidden in Display, which is the list as it was before the row.
 */
const artifacts = `${import.meta.dirname}/../artifacts`
const phone = (colorScheme: 'light' | 'dark'): Viewport => ({ name: `phone-${colorScheme}`, width: 390, height: 844, colorScheme, touch: true })
const desktop = (colorScheme: 'light' | 'dark'): Viewport => ({ name: `desktop-${colorScheme}`, width: 1280, height: 800, colorScheme })
const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const script = JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] }])

/** Where the first thread starts, read in one step: a row the list redraws between two calls has no box to read. */
const firstRowTop = (page: Page) =>
  Effect.promise(async () => {
    const top = await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('#thread-list [data-thread]')].find(each => each.getBoundingClientRect().height > 0)
      return row === undefined ? false : { y: row.getBoundingClientRect().y }
    })
    const at = await top.jsonValue()
    return at === false ? Number.NaN : at.y
  })

/** The list with the row off or on, as Display keeps it on this device. */
const withRow = (page: Page, viewport: Viewport, on: boolean) =>
  Effect.gen(function* () {
    yield* Effect.promise(() =>
      page.evaluate(filterRow => {
        const kept = { dense: true, modelNames: false, expandSubagents: true, filterRow }
        globalThis.localStorage.setItem('notrecode.thread-list.display', JSON.stringify(kept))
      }, on),
    )
    yield* Effect.promise(() => page.reload())
    yield* openThreads(page, viewport)
    yield* seeText(page, '[data-section="needs-you"]', 'Fix the login redirect')
    yield* seeText(page, '#thread-list', 'Draft the release notes')
    // The count cards come after the rows, once the server has answered, and push them down: measured before, the rows lie. A wide
    // page holds them too, and hides them.
    yield* seeAttached(page, '[data-summary="needs-you"][data-count="1"]')
    yield* seeAttached(page, '[data-summary="earlier"][data-count="6"]')
  })

describe('web: a phone filters its threads in one tap', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the chips take one 44 px row, filter on a tap and scroll sideways; a wide page draws none',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'phone-filter-row-' }))
          const session = yield* openSession(script, { artifacts, env: { HOME: home } })
          const light = phone('light')
          const page = yield* session.open(light)
          const server = (yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))) ?? ''
          const token = (yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))) ?? ''
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const seeded = [
            ['storefront', 'Speed up the product page'],
            ['storefront', 'Add gift cards to checkout'],
            ['mobile-app', 'Draft the release notes'],
            ['mobile-app', 'Crash when the camera is denied'],
            ['billing-service', 'Retry failed invoices'],
            ['design-system', 'Contrast of the muted text'],
          ] as const
          for (const [name, title] of seeded) {
            const project = path.join(home, 'dev', name)
            yield* fs.makeDirectory(project, { recursive: true })
            const created = yield* Effect.flatMap(invoke('threads.create', { title, project }), Schema.decodeUnknownEffect(Created))
            yield* invoke('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: title }] })
          }
          yield* fill(page, '#message-draft', 'Fix the login redirect')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')

          yield* withRow(page, light, false)
          const before = yield* firstRowTop(page)
          yield* session.paths.shoot(page, 'phone-filter-row/list-phone-light-off.png')
          yield* withRow(page, light, true)
          yield* seeVisible(page, '#thread-filter-row')
          const pushed = (yield* firstRowTop(page)) - before
          assert.isAbove(pushed, 0, 'the row is drawn over the first thread')
          assert.isAtMost(pushed, 44.5, `the chips push the first thread down by one row, not ${pushed} px`)
          yield* session.paths.shoot(page, 'phone-filter-row/list-phone-light.png')

          const row = page.locator('#thread-filter-row')
          const sizes = yield* Effect.promise(() =>
            row.locator('button').evaluateAll(all => all.map(each => ({ label: each.textContent, box: each.getBoundingClientRect() }))),
          )
          for (const { label, box } of sizes) assert.isTrue(box.width >= 44 && box.height >= 44, `${label} is ${box.width} × ${box.height}`)
          const cut = sizes.filter(({ box }) => box.left < light.width - 12 && box.right > light.width)
          assert.lengthOf(cut, 1, 'the screen’s edge cuts one chip, which says that more follow')
          assert.isTrue(yield* Effect.promise(() => row.evaluate(each => each.scrollWidth > each.clientWidth)), 'the row scrolls sideways')
          assert.isTrue(yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth)), 'the page does not')

          yield* Effect.promise(() => row.locator('[data-filter-chip="needs-you"]').tap())
          yield* Effect.promise(() => page.locator('#thread-list [data-thread]', { hasText: 'Draft the release notes' }).waitFor({ state: 'detached' }))
          yield* seeText(page, '#thread-list', 'Fix the login redirect')
          yield* session.paths.shoot(page, 'phone-filter-row/list-phone-light-needs-you.png')
          yield* Effect.promise(() => row.locator('[data-filter-chip="all"]').tap())
          const mobile = row.locator(`[data-filter-chip="project:${path.join(home, 'dev', 'mobile-app')}"]`)
          yield* Effect.promise(() => mobile.tap())
          yield* seeText(page, '#thread-list', 'Draft the release notes')
          yield* Effect.promise(() => page.locator('#thread-list [data-thread]', { hasText: 'Retry failed invoices' }).waitFor({ state: 'detached' }))
          // The server's counts of that project follow the rows: its section with nothing in it leaves then.
          yield* Effect.promise(() => page.locator('[data-section="needs-you"]').waitFor({ state: 'detached' }))
          yield* session.paths.shoot(page, 'phone-filter-row/list-phone-light-project.png')
          // The keyboard reaches and presses a chip as it does any button.
          yield* Effect.promise(async () => {
            await mobile.focus()
            await page.keyboard.press('Space')
          })
          yield* seeText(page, '#thread-list', 'Retry failed invoices')

          const night = phone('dark')
          const dark = yield* session.open(night)
          yield* withRow(dark, night, false)
          yield* session.paths.shoot(dark, 'phone-filter-row/list-phone-dark-off.png')
          yield* withRow(dark, night, true)
          yield* session.paths.shoot(dark, 'phone-filter-row/list-phone-dark.png')

          for (const scheme of ['light', 'dark'] as const) {
            const view = desktop(scheme)
            const wide = yield* session.open(view)
            yield* withRow(wide, view, true)
            assert.isFalse(yield* Effect.promise(() => wide.locator('#thread-filter-row').isVisible()), 'a wide page draws no chips')
            yield* Effect.promise(() => wide.locator('#thread-display').click())
            yield* seeVisible(wide, '[data-list-option="display:dense"]')
            assert.strictEqual(yield* Effect.promise(() => wide.locator('[data-list-option="display:filterRow"]').count()), 0, 'nor offers to hide them')
            yield* Effect.promise(() => wide.keyboard.press('Escape'))
            yield* session.paths.shoot(wide, `phone-filter-row/list-desktop-${scheme}.png`)
          }
          assert.deepStrictEqual(session.pageErrors, [])
        }).pipe(Effect.scoped),
      { timeout: 180_000 },
    )
  })
})
