import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, maoCli, openSession, openSettings, pickOption, platform, press, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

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
              yield* seeText(page, '#budgets', 'No budgets yet.')
              yield* seeAttached(page, '#budget-form')
              yield* fill(page, '#budget-id', 'web-tokens')
              yield* pickOption(page, 'budget-scope', 'installation')
              yield* pickOption(page, 'budget-metric', 'tokens')
              yield* fill(page, '#budget-limit', '100000')
              yield* Effect.promise(() => page.locator('#budget-save').click())
              yield* seeText(page, '#budgets-list', '0 tokens of 100000 tokens · 0% · day')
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
            yield* seeText(page, '#budgets-list', `${phone(viewport) ? 84000 : 42000} tokens of 100000 tokens · ${expected.replace('%', '')}%`)
            yield* shoot('02-settings')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports with a turn each.
      60_000,
    )
  })
})
