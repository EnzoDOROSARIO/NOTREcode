import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's minimap on the thread's right edge: a mark per message a person sent, the turn in view marked; hovering the rail
 * opens the list of those messages, and a press scrolls the transcript to one, which becomes the turn in view.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const long = (n: number) => ({ text: [`Answer ${n}. ${'A long paragraph that makes the transcript scroll. '.repeat(30)}`] })

const script = JSON.stringify([long(1), long(2), long(3), long(4)])

const current = (page: import('@playwright/test').Page) =>
  Effect.promise(() => page.locator('[data-turn-mark][data-current]').first().getAttribute('aria-label', { timeout: 5_000 }))

describe('web: the turn rail (minimap)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'marks the turn in view, lists the turns on hover, and jumps to the one pressed',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(script)
          const page = yield* open(desktop)
          for (const [index, question] of ['First: the build', 'Second: the tests', 'Third: the docs', 'Fourth: the release'].entries()) {
            yield* fill(page, '#message-draft', question)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', `Answer ${index + 1}.`)
          }
          yield* Effect.promise(() => page.locator('[data-turn-mark]').nth(3).waitFor({ state: 'attached', timeout: 10_000 }))
          // At the end of the transcript, the last turn is the one in view.
          yield* Effect.promise(() => page.locator('[data-turn-mark][data-current]').first().waitFor({ state: 'attached', timeout: 10_000 }))
          assert.strictEqual(yield* current(page), 'Fourth: the release')

          yield* Effect.promise(() => page.locator('[data-part="turn-rail"]').hover())
          yield* Effect.promise(() => page.locator('[data-part="turn-list"]').waitFor({ state: 'visible', timeout: 5_000 }))
          assert.deepStrictEqual(yield* Effect.promise(() => page.locator('[data-turn-entry]').allInnerTexts()), [
            'First: the build',
            'Second: the tests',
            'Third: the docs',
            'Fourth: the release',
          ])
          yield* paths.shoot(page, 'turn-rail/desktop-01-list.png')
          yield* Effect.promise(() => page.locator('[data-turn-entry]').nth(1).click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('[data-turn-mark][data-current]')?.getAttribute('aria-label') === 'Second: the tests', null, {
              timeout: 5_000,
            }),
          )
          yield* Effect.promise(() => page.mouse.move(10, 10))
          yield* paths.shoot(page, 'turn-rail/desktop-02-jumped.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, four scripted turns.
      90_000,
    )
  })
})
