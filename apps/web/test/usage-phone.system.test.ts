import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, openSettings, platform, press, pressKey, seeAttached, seeText, seeVisible, settingsTab, type Viewport } from './dev-session.ts'
import { writeScreenshotReported } from './screenshot-write.ts'

/**
 * Settings › Usage on a phone (work order AA9): bars are unreadable at 390 px — a 8 px meter under a truncated label
 * says nothing a person can act on — so below the phone breakpoint the same report is drawn as a table of period,
 * breakdown, cost and tokens, with the chart one tap away. This test records turns through the production model path,
 * opens the panel at 390 and at 1280, and takes the reference pictures under `artifacts/usage-phone/`
 * (`MAOCODE_SCREENSHOTS=1` refreshes them).
 */

const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const phoneDark: Viewport = { name: 'phone-dark', width: 390, height: 844, touch: true, colorScheme: 'dark' }
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** Two turns, replayed in call order by the scripted provider; one page per viewport. */
const turns = [
  { text: ['First answer'], usage: { inputTokens: 1_200, outputTokens: 300, cachedTokens: 400 } },
  { text: ['Second answer'], usage: { inputTokens: 800, outputTokens: 200 } },
]
// Three pages take their turns from the one script, in call order: a page short of turns would fail the phone's.
const script = JSON.stringify([...turns, ...turns, ...turns])

/** Writes one committed reference picture: the phone captures live in their own directory, not the flat artifacts root. */
const shoot = (page: Page, name: string) => {
  if (globalThis.process?.env.MAOCODE_SCREENSHOTS !== '1') return Effect.void
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const directory = path.join(path.resolve(import.meta.dirname, '..'), 'artifacts', 'usage-phone')
    yield* fs.makeDirectory(directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
    yield* writeScreenshotReported({ file: path.join(directory, name), bytes })
  })
}

/** Opens Settings › Usage and waits for the panel the read draws (the chart or its table, whichever the width draws). */
const openUsage = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openSettings(page, viewport)
    yield* settingsTab(page, 'Usage')
    yield* seeAttached(page, '#usage')
  })

/** Two recorded turns: the first creates the thread, both record usage. */
const twoTurns = (page: Page) =>
  Effect.gen(function* () {
    yield* fill(page, '#message-draft', 'First')
    yield* press(page, '#message-draft', 'Enter')
    yield* seeText(page, '#messages', 'First answer')
    yield* seeAttached(page, '#run-state[data-state="completed"]')
    yield* fill(page, '#message-draft', 'Second')
    yield* press(page, '#message-draft', 'Enter')
    yield* seeText(page, '#messages', 'Second answer')
    yield* seeAttached(page, '#run-state[data-state="completed"]')
  })

const innerTexts = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).allInnerTexts())

describe('web: usage on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the same report as a table at 390 px, keeps the breakdown and the window in the URL, and hands back the chart in one tap',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(script)
          const page = yield* open(phone)
          yield* seeAttached(page, '#thread-view[data-empty="true"]')
          yield* twoTurns(page)
          yield* openUsage(page, phone)

          // The table is what a phone draws, and the bars are one tap away instead of on screen.
          yield* seeVisible(page, '#usage-table')
          assert.isFalse(yield* Effect.promise(() => page.locator('#usage-chart').isVisible()), 'a phone draws the table, not the bars')

          // The same series: one row per report row, and the chart behind the tap holds exactly as many.
          const rows = yield* Effect.promise(() => page.locator('#usage-table tbody tr').count())
          const chartRowCount = yield* Effect.promise(() => page.locator('#usage-chart li[data-part="usage-row"]').count())
          assert.isAtLeast(rows, 1, 'the recorded calls drew no table row')
          assert.strictEqual(rows, chartRowCount, 'the table and the chart draw different series')

          // The four columns a person can total: the period the row covers, what it is broken down by, its cost, its tokens.
          assert.deepStrictEqual(yield* innerTexts(page, '#usage-table thead th'), ['Period', 'Provider', 'Cost', 'Tokens'])

          // The period is the window the read asked for, named in the panel's own words — never a date invented here.
          const periods = yield* innerTexts(page, '#usage-table tbody td[data-part="usage-period"]')
          assert.deepStrictEqual(
            periods,
            periods.map(() => 'Last 7 days'),
            'a row does not name the window it covers',
          )

          // Every row is the row the chart draws, with the cost the chart printed: the table never recomputes a number.
          const cells = yield* Effect.promise(() =>
            page.locator('#usage-table tbody tr').evaluateAll(rows =>
              rows.map(row => ({
                key: row.getAttribute('data-key'),
                period: row.querySelector('[data-part="usage-period"]')?.textContent ?? '',
                cost: row.querySelector('[data-part="usage-cost"]')?.textContent ?? '',
                tokens: row.querySelector('[data-part="usage-tokens"]')?.textContent ?? '',
              })),
            ),
          )
          const chartRows = yield* Effect.promise(() =>
            page
              .locator('#usage-chart li[data-part="usage-row"]')
              .evaluateAll(rows =>
                rows.map(row => ({ key: row.getAttribute('data-key'), numbers: row.querySelector('[data-part="usage-numbers"]')?.textContent ?? '' })),
              ),
          )
          for (const [index, cell] of cells.entries()) {
            const drawn = chartRows[index]
            assert.isDefined(drawn, 'the chart has fewer rows than the table')
            assert.strictEqual(cell.key, drawn.key, 'the table and the chart order their rows differently')
            // The chart's numbers read "<calls> · <tokens> tok · <cost>"; the table's cost is that same cost, digit for digit.
            assert.include(drawn.numbers, cell.cost.replace('≈', ''), `${cell.key ?? 'none'}: the table prints a cost the report never answered`)
            assert.match(cell.tokens, /^[0-9.,]+k? tok$/u)
            assert.strictEqual(cell.period, 'Last 7 days')
          }

          // Nothing is drawn wider than the viewport: a phone scrolls a page sideways only when a view overflows it.
          const overflow = yield* Effect.promise(() => page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth })))
          assert.isAtMost(overflow.page, overflow.window, 'the Usage panel is wider than a phone')
          yield* shoot(page, '01-phone-table.png')

          // One tap gives the bars back, and takes the table away: one of the two, never both.
          yield* Effect.promise(() => page.locator('#usage-chart-toggle').click())
          yield* seeVisible(page, '#usage-chart')
          assert.isFalse(yield* Effect.promise(() => page.locator('#usage-table').isVisible()), 'the chart and the table are drawn together')
          yield* shoot(page, '03-phone-chart.png')
          yield* Effect.promise(() => page.locator('#usage-chart-toggle').click())
          yield* seeVisible(page, '#usage-table')

          // The breakdown this width draws is the one the URL names: another breakdown is another link, and the table follows.
          yield* Effect.promise(() => page.getByRole('dialog').locator('#usage-by-model').click())
          yield* Effect.promise(() => page.waitForURL(/p\.usage\.by=model/u, { timeout: 10_000 }))
          // The read that follows a choice is a read: the table is drawn from its answer, and not before it.
          yield* seeVisible(page, '#usage-table')
          assert.deepStrictEqual(yield* innerTexts(page, '#usage-table thead th'), ['Period', 'Model', 'Cost', 'Tokens'])

          // The window is the second half of the same link: a chosen range is in the address bar and in every row.
          yield* Effect.promise(() => page.getByRole('dialog').locator('#usage-range-30d').click())
          yield* Effect.promise(() => page.waitForURL(/p\.usage\.range=30d/u, { timeout: 10_000 }))
          yield* Effect.promise(() =>
            page.locator('#usage-table tbody td[data-part="usage-period"]', { hasText: 'Last 30 days' }).first().waitFor({ state: 'visible', timeout: 10_000 }),
          )
          yield* shoot(page, '04-phone-table-30d.png')

          // A phone loses the dialog into a pushed section: Back returns to the list, then Escape closes it. The key is
          // the shell's, not the panel's: the panel is unmounted by then.
          yield* Effect.promise(() => page.locator('#settings-section-back').click())
          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* Effect.promise(() => page.close())

          // The same table in the dark, from a page that booted dark: a colour scheme is the page's, not a repaint's.
          const dark = yield* open(phoneDark)
          yield* seeAttached(dark, '#thread-view[data-empty="true"]')
          yield* twoTurns(dark)
          yield* openUsage(dark, phoneDark)
          yield* seeVisible(dark, '#usage-table')
          yield* shoot(dark, '02-phone-table-dark.png')
          yield* press(dark, '#usage', 'Escape')
          yield* Effect.promise(() => dark.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* Effect.promise(() => dark.close())

          // The same panel on a desk keeps the chart it always drew: the table is a phone layout, not a replacement.
          const wide = yield* open(desktop)
          yield* seeAttached(wide, '#thread-view[data-empty="true"]')
          yield* twoTurns(wide)
          yield* openUsage(wide, desktop)
          yield* seeVisible(wide, '#usage-chart')
          assert.isFalse(yield* Effect.promise(() => wide.locator('#usage-table').isVisible()), 'a wide screen draws the phone table')
          assert.isFalse(yield* Effect.promise(() => wide.locator('#usage-chart-toggle').isVisible()), 'a wide screen offers a chart toggle it has no use for')
          yield* shoot(wide, '05-desktop-chart.png')
          yield* press(wide, '#usage', 'Escape')
          yield* Effect.promise(() => wide.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* Effect.promise(() => wide.close())

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process and three Chromium pages, six scripted turns; the first open pays the island's chunk.
      180_000,
    )
  })
})
