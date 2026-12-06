import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import {
  fill,
  maoCli,
  openSession,
  openSettings,
  pickOption,
  platform,
  press,
  pressKey,
  seeAttached,
  seeText,
  seeVisible,
  settingsTab,
  type Viewport,
} from './dev-session.ts'

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const desktopView: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phoneView: Viewport = { name: 'phone', width: 390, height: 844 }
const viewports: ReadonlyArray<Viewport> = [desktopView, phoneView]

const phone = (viewport: Viewport) => viewport.width < 640

/** Each turn spends 42000 tokens of the 100000 budget: 42 % after the desktop turn, 84 % (alert) after the phone one. */
const script = JSON.stringify([
  { text: ['Spent.'], usage: { inputTokens: 40_000, outputTokens: 2_000 } },
  { text: ['Spent.'], usage: { inputTokens: 40_000, outputTokens: 2_000 } },
])

describe('web: budgets', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Settings › Budgets sets the first budget; the thread header shows how full it is',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession(script)
          // Settings opens as a tab by default; this walk is the dialog's (`settingsTab` reads the dialog's tabs).
          yield* maoCli(home, ['config', 'set', 'web.settingsOpensIn', 'overlay'])
          // Settings › Budgets is listed only while the plugin is on (N1): Settings › Plugins or the CLI turns it on.
          yield* maoCli(home, ['plugins', 'enable', 'budgets'])
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `budgets-${viewport.name}-${name}.png`)
            const openBudgets = Effect.gen(function* () {
              yield* openSettings(page, viewport)
              yield* settingsTab(page, 'Budgets')
              yield* seeAttached(page, '#budgets')
            })

            if (!phone(viewport)) {
              yield* openBudgets
              // The plugin is on and holds no budget yet: the first one is set here.
              yield* seeText(page, '[data-budgets-empty]', 'No budgets')
              yield* Effect.promise(() => page.locator('[data-budgets-empty] button').click())
              yield* seeAttached(page, '#budget-form')
              yield* fill(page, '#budget-id', 'web-tokens')
              yield* pickOption(page, 'budget-scope', 'installation')
              yield* pickOption(page, 'budget-metric', 'tokens')
              yield* pickOption(page, 'budget-window', 'day')
              yield* fill(page, '#budget-limit', '100000')
              yield* Effect.promise(() => page.locator('#budget-save').click())
              yield* seeText(page, '#budgets-list', '0 tokens of 100,000 tokens today')
              yield* press(page, '#budgets', 'Escape')
            }

            yield* fill(page, '#message-draft', `Spend some tokens (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Spent.')
            const expected = phone(viewport) ? '84%' : '42%'
            yield* seeText(page, 'button[data-budget-indicator]', expected)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('button[data-budget-indicator]').first().getAttribute('data-state')),
              phone(viewport) ? 'alert' : 'ok',
            )
            // The chip never squeezes the title to an ellipsis on a phone: the model chip gives way first. A wide screen
            // names the thread in its tab only (DESIGN.md, Panels 1).
            if (phone(viewport)) {
              const titleWidth = yield* Effect.promise(() => page.locator('#thread-title').evaluate(element => element.getBoundingClientRect().width))
              assert.isAtLeast(titleWidth, 96, `the title keeps room for a few words (${titleWidth}px)`)
            } else yield* seeText(page, '[data-wb-tab]', 'Spend some tokens')
            yield* shoot('01-header')

            yield* openBudgets
            yield* seeText(page, '#budgets-list', `${phone(viewport) ? '84,000' : '42,000'} tokens of 100,000 tokens today`)
            yield* seeText(page, '#budgets-list [data-budget-percent]', expected)
            yield* shoot('02-settings')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports with a turn each.
      60_000,
    )

    it.effect(
      'a budget holding a run is a palette row, "Resume runs held by <id>", that resumes it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession(JSON.stringify([{ text: ['Resumed.'], usage: { inputTokens: 10, outputTokens: 2 } }]))
          // Ten tokens a day: the turn's first model call is refused before the provider runs, and the run is held.
          yield* maoCli(home, ['budgets', 'set', 'tiny', '--scope', 'installation', '--metric', 'tokens', '--window', 'day', '--limit', '10'])
          const desktop = yield* open(desktopView)
          yield* fill(desktop, '#message-draft', 'Spend over the budget')
          yield* press(desktop, '#message-draft', 'Enter')
          yield* seeText(desktop, '#run-reason', 'tiny')
          // Raised without resuming: what continues the run is the palette row.
          yield* maoCli(home, ['budgets', 'set', 'tiny', '--limit', '100000000', '--no-resume'])
          const row = '#palette-list [role="option"][data-value=\'action:budgets.resume:row:{"budgetId":"tiny"}\']'
          const palette = (viewport: Viewport, page: Page) =>
            Effect.gen(function* () {
              yield* pressKey(page, `${modKey}+k`)
              yield* seeVisible(page, '#palette-input', 20_000)
              yield* fill(page, '#palette-input', 'resume')
              yield* seeText(page, row, 'Resume runs held by tiny')
              yield* paths.shoot(page, `budgets-${viewport.name}-03-palette-resume.png`)
            })
          const phonePage = yield* open(phoneView)
          yield* palette(phoneView, phonePage)
          yield* Effect.promise(() => phonePage.close())
          yield* palette(desktopView, desktop)
          yield* Effect.promise(() => desktop.locator(row).click())
          yield* seeText(desktop, '#messages', 'Resumed.')
          yield* paths.shoot(desktop, 'budgets-desktop-04-resumed.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, a refused turn, two CLI writes and the resumed turn.
      60_000,
    )
  })
})
