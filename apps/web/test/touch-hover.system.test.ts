import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from './dev-session.ts'

/**
 * A tap on a phone leaves no hover tint (plans/17 WB6): `_hover` is `@media (hover: hover)` in the maocode preset, so a
 * touch screen (`hover: none`) never draws it, though the tapped element still matches `:hover` afterwards.
 */
const phone: Viewport = { name: 'phone-touch', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('touch hover', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a tapped list row keeps its resting background',
      () =>
        Effect.gen(function* () {
          const { paths, openAt, pageErrors } = yield* openSession(JSON.stringify([]))
          const page = yield* openAt(phone, '/?gallery')
          // The second row is not the current one: at rest it has no background.
          const row = page.locator('a[href="#"]:not([aria-current])').first()
          yield* Effect.promise(() => row.waitFor({ timeout: 0 }))
          const resting = yield* Effect.promise(() => row.evaluate(element => getComputedStyle(element).backgroundColor))
          yield* Effect.promise(() => row.tap())
          const tapped = yield* Effect.promise(() =>
            // The tint would fade in (a 120 ms transition): read it once every transition on the row has settled.
            row.evaluate(async element => {
              await Promise.all(element.getAnimations().map(animation => animation.finished))
              return { hover: element.matches(':hover'), background: getComputedStyle(element).backgroundColor }
            }),
          )
          assert.isTrue(tapped.hover, 'the tap left the row in :hover, as a touch screen does')
          assert.strictEqual(tapped.background, resting, 'no hover tint after the tap')
          const canHover = yield* Effect.promise(() => page.evaluate(() => globalThis.matchMedia('(hover: hover)').matches))
          assert.isFalse(canHover)
          yield* paths.shoot(page, 'phone-touch-hover-01-tapped.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
