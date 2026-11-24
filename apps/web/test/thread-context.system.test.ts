import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, text, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/**
 * Per viewport: a first build answer, the plan turn, then the build turn the approval starts. The dev agent's tools
 * (`demo.write`, `demo.notify`) are mutations, so plan mode offers it none and the plan is text only.
 */
const perViewport = [
  { text: ['Hello.'], usage: { inputTokens: 900, outputTokens: 5, cachedTokens: 0 } },
  { text: ['## Plan\n1. Add a greeting file.'], usage: { inputTokens: 1_200, outputTokens: 10, cachedTokens: 1_000 } },
  { text: ['Built it.'], usage: { inputTokens: 1_300, outputTokens: 5, cachedTokens: 1_100 } },
]
const script = JSON.stringify([...perViewport, ...perViewport])

describe('web: context meter and plan mode', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the header meter opens the breakdown; plan mode toggles above the composer and approving the plan builds it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const meter = viewport.name === 'phone' ? '#context-meter-bar' : '#context-meter'
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-context-${name}.png`)

            yield* fill(page, '#message-draft', `Say hello (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Hello.')
            yield* seeText(page, meter, '%')
            // A phone header is full (model, goal, wake, commands): the meter sits beside Plan there instead.
            assert.strictEqual(yield* Effect.promise(() => page.locator('#context-meter').isVisible()), viewport.name !== 'phone')

            yield* Effect.promise(() => page.locator(meter).click())
            yield* seeAttached(page, '#context-sheet')
            yield* seeText(page, '#context-sections', 'tools')
            yield* seeText(page, '#context-cache', 'cache hit')
            assert.include(yield* text(page, '#context-sheet'), 'build mode')
            yield* shoot('01-breakdown')
            yield* Effect.promise(() => page.locator('#context-close').click())
            yield* Effect.promise(() => page.locator('#context-sheet').waitFor({ state: 'detached', timeout: 0 }))

            yield* Effect.promise(() => page.locator('#plan-toggle').click())
            yield* seeAttached(page, '#plan-approve')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#plan-toggle').getAttribute('aria-pressed')), 'true')
            yield* fill(page, '#message-draft', 'Plan a greeting file')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Add a greeting file.')
            yield* shoot('02-plan-mode')
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth))
            assert.isAtMost(overflow, viewport.width, 'the plan bar fits the viewport')

            yield* Effect.promise(() => page.locator('#plan-approve').click())
            yield* seeText(page, '#messages', 'Built it.')
            yield* Effect.promise(() => page.locator('#plan-approve').waitFor({ state: 'detached', timeout: 0 }))
            assert.strictEqual(yield* Effect.promise(() => page.locator('#plan-toggle').getAttribute('aria-pressed')), 'false')
            yield* shoot('03-approved')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of turns and clicks.
      90_000,
    )
  })
})
