import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, type Viewport } from './dev-session.ts'

/**
 * DSH's rail foot (owner round 4, r4-img3/4): 30 px icon controls, each named by a dark tip beside the rail on hover and
 * on keyboard focus, drawn in the top layer (`shell/tips.ts`).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const tip = '[data-shell-tip]'

describe('web: the rail foot tips', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names each icon in a tip beside the rail, on hover and on keyboard focus',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession('[]')
          const page = yield* open(desktop)
          yield* seeAttached(page, '#open-settings')
          const button = yield* Effect.promise(() => page.locator('#open-settings').boundingBox())
          assert.strictEqual(Math.round(button?.width ?? 0), 30, 'DSH-sized: a 30 px control, not the 36 px icon button')
          yield* Effect.promise(() => page.locator('#open-settings').hover())
          yield* Effect.promise(() => page.locator(tip).waitFor({ state: 'visible', timeout: 5_000 }))
          assert.strictEqual(yield* Effect.promise(() => page.locator(tip).textContent()), 'Settings')
          const box = yield* Effect.promise(() => page.locator(tip).boundingBox())
          assert.isAtLeast(box?.x ?? 0, (button?.x ?? 0) + (button?.width ?? 0), 'the tip sits right of the rail')
          yield* paths.shoot(page, 'web-thread-ux/rail-tip-desktop.png')
          // Leaving hides it; a keyboard's focus shows it again at once.
          yield* Effect.promise(() => page.mouse.move(640, 400))
          yield* Effect.promise(() => page.locator(tip).waitFor({ state: 'hidden', timeout: 5_000 }))
          yield* Effect.promise(() => page.locator('#open-settings').focus())
          yield* Effect.promise(() => page.keyboard.press('Shift+Tab'))
          yield* Effect.promise(() => page.keyboard.press('Tab'))
          yield* Effect.promise(() => page.locator(tip).waitFor({ state: 'visible', timeout: 5_000 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
