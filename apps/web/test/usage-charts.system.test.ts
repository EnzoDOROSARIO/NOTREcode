import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { fill, openSession, openSettings, platform, press, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

/**
 * Settings › Usage as charts (owner ask O2, `plugins/observability/README.md`): the four breakdowns over real recorded calls,
 * in the real app. This test records turns through the production model path, opens the panel at both widths, and takes
 * the reference pictures (`MAOCODE_SCREENSHOTS=1` refreshes them).
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const phone = (viewport: Viewport) => viewport.width < 768

/**
 * Two turns, replayed in call order by the scripted provider. Both viewports share one dev process, so the script holds
 * four per page: the provider consumes them across pages, and a short script would fail the phone's turns instead.
 */
const turns = [
  { text: ['First answer'], usage: { inputTokens: 1_200, outputTokens: 300, cachedTokens: 400 } },
  { text: ['Second answer'], usage: { inputTokens: 800, outputTokens: 200 } },
]
const script = JSON.stringify([...turns, ...turns, ...turns, ...turns])

/** Opens Settings › Usage and waits for the chart the read draws. */
const openUsage = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openSettings(page, viewport)
    yield* settingsTab(page, 'Usage')
    yield* seeAttached(page, '#usage')
  })

describe('web: usage charts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the provider, account, model and project breakdowns of the calls this session recorded',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `usage-charts-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#thread-view[data-empty="true"]')

            // Two turns: the first creates the thread, both record usage.
            yield* fill(page, '#message-draft', 'First')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'First answer')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* fill(page, '#message-draft', 'Second')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Second answer')
            yield* seeAttached(page, '#run-state[data-state="completed"]')

            yield* openUsage(page, viewport)
            // A phone draws the same breakdown as a table first; its toggle hands the chart back.
            if (phone(viewport)) yield* Effect.promise(() => page.locator('#usage-chart-toggle').click())
            // The chart opens on the provider breakdown, drawing the scripted provider's one row.
            yield* seeText(page, '#usage-chart', 'scripted')
            yield* shoot('01-provider')

            // The same records, by model: the two scripted models a turn can run.
            yield* Effect.promise(() => page.getByRole('dialog').locator('#usage-by-model').click())
            yield* seeText(page, '#usage-chart', 'scripted/')
            yield* shoot('02-model')

            // By project: the thread records the dev entry's project, so the rows under it are real.
            yield* Effect.promise(() => page.getByRole('dialog').locator('#usage-by-project').click())
            yield* seeAttached(page, '#usage-chart')
            yield* shoot('03-project')

            // By account: the scripted provider bills directly, so the honest answer is the "no account" row.
            yield* Effect.promise(() => page.getByRole('dialog').locator('#usage-by-account').click())
            yield* seeText(page, '#usage-chart', 'No account (billed directly)')
            yield* shoot('04-account')

            // A phone loses the dialog into a pushed section: Back returns to the list, then Escape closes it.
            // The list no longer draws the Usage section, so Escape goes to the dialog itself.
            if (phone(viewport)) yield* Effect.promise(() => page.locator('#settings-section-back').click())
            yield* Effect.promise(() => page.getByRole('dialog').press('Escape'))
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }),
      // One dev process, two Chromium pages, four scripted turns; the phone pass pays a second first open.
      180_000,
    )
  })
})
