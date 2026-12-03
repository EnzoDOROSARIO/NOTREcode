import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's minimap on the thread's right edge (owner round 3, r3-img14): a mark per turn on a pill, the turn in view marked;
 * hovering a mark opens its card (what the turn did, the person's words, the start of the answer), ↑ ↓ step between
 * turns, and a press scrolls the transcript to one, which becomes the turn in view. The column edge shows its grip.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const long = (n: number) => ({ text: [`Answer ${n}. ${'A long paragraph that makes the transcript scroll. '.repeat(30)}`] })

const script = JSON.stringify([long(1), long(2), long(3), long(4)])

const current = (page: import('@playwright/test').Page) =>
  Effect.promise(() => page.locator('[data-turn-mark][data-current]').first().getAttribute('aria-label', { timeout: 5_000 }))

describe('web: the turn rail (minimap)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'marks the turn in view, cards a turn on hover, steps with its arrows, jumps to the one pressed, and shows the column grip',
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
          assert.strictEqual(yield* current(page), 'Answered: Fourth: the release')

          // DSH's card: hovering a mark names what the turn did, the person's words and the start of the answer.
          yield* Effect.promise(() => page.locator('[data-turn-mark]').nth(1).hover())
          const card = page.locator('[data-turn-mark]').nth(1).locator('[data-part="turn-card"]')
          yield* Effect.promise(() => card.waitFor({ state: 'visible', timeout: 5_000 }))
          const shown = yield* Effect.promise(() => card.locator(':scope > span').allTextContents())
          assert.deepStrictEqual(shown.slice(0, 2), ['Answered', 'Second: the tests'])
          assert.match(shown[2] ?? '', /^Answer 2\./u, 'the card previews the answer')
          // The card sits left of the rail, inside the window.
          const box = yield* Effect.promise(() => card.boundingBox())
          const rail = yield* Effect.promise(() => page.locator('[data-part="turn-rail"]').boundingBox())
          assert.isAtMost((box?.x ?? 0) + (box?.width ?? 0), (rail?.x ?? 0) + 1, 'the card opens left of the rail')
          assert.isAtLeast(box?.x ?? -1, 0, 'the card stays inside the window')
          yield* paths.shoot(page, 'turn-rail/desktop-01-list.png')
          yield* Effect.promise(() => page.locator('[data-turn-mark]').nth(1).click())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.querySelector('[data-turn-mark][data-current]')?.getAttribute('aria-label') === 'Answered: Second: the tests',
              null,
              {
                timeout: 5_000,
              },
            ),
          )
          // ↓ steps to the next turn, ↑ back.
          yield* Effect.promise(() => page.locator('[data-part="turn-next"]').click())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.querySelector('[data-turn-mark][data-current]')?.getAttribute('aria-label') === 'Answered: Third: the docs',
              null,
              {
                timeout: 5_000,
              },
            ),
          )
          yield* Effect.promise(() => page.locator('[data-part="turn-previous"]').click())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.querySelector('[data-turn-mark][data-current]')?.getAttribute('aria-label') === 'Answered: Second: the tests',
              null,
              {
                timeout: 5_000,
              },
            ),
          )
          // No turn here changed a file: the filter has nothing to keep.
          assert.isTrue(yield* Effect.promise(() => page.locator('[data-part="turn-filter"]').isDisabled()))
          yield* Effect.promise(() => page.mouse.move(10, 10))
          yield* paths.shoot(page, 'turn-rail/desktop-02-jumped.png')

          // The column edge shows its grip while the pointer is on the thread, so it can be found and dragged.
          yield* Effect.promise(() => page.locator('#messages').hover())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => {
                // Opaque once the grip's fade-in has ended: `rgb(…)`, never the transparent or half-faded `rgba(…)`.
                const handle = document.querySelector('[id^="column-handle"]')
                return handle !== null && getComputedStyle(handle, '::after').backgroundColor.startsWith('rgb(')
              },
              null,
              { timeout: 5_000 },
            ),
          )
          yield* paths.shoot(page, 'turn-rail/desktop-03-column-grip.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, four scripted turns.
      90_000,
    )
  })
})
