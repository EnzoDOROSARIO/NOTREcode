import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * Where one browser system test's seconds go, as a measurement rather than a claim: one dev boot, one Chromium page, one
 * seeded scripted turn, one claim (a read of the drawn thread list). Each phase is timed and printed; five runs of this
 * file on one host are the five samples `plans/work/test-shape.md` §5 is written from.
 *
 * A probe, not a guard: it asserts only that every phase took some time, because the numbers are the output.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('where a browser system test’s seconds go', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one dev boot, one page, one scripted turn, one claim',
      () =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis
          const session = yield* openSession(JSON.stringify([{ text: ['Measured.'] }]))
          const booted = yield* Clock.currentTimeMillis
          const page = yield* session.open(desktop)
          yield* Effect.promise(() => page.locator('#threads').waitFor({ state: 'attached', timeout: 30_000 }))
          const opened = yield* Clock.currentTimeMillis
          yield* fill(page, '#message-draft', 'Measure this')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Measured.')
          const seeded = yield* Clock.currentTimeMillis
          yield* Effect.promise(() => page.locator('#threads [data-thread]').first().waitFor({ timeout: 20_000 }))
          const rows = yield* Effect.promise(() => page.locator('#threads [data-thread]').count())
          const claimed = yield* Clock.currentTimeMillis
          const sample = { boot: booted - started, browser: opened - booted, seed: seeded - opened, claim: claimed - seeded }
          console.log(`[phases] ${JSON.stringify(sample)}`)
          assert.isAbove(rows, 0, 'the turn drew its thread row')
          assert.isAbove(sample.boot, 0, 'the dev server took some time to boot')
          assert.isAbove(sample.browser, 0, 'the browser took some time to open the page')
          assert.isAbove(sample.seed, 0, 'the scripted turn took some time')
          assert.isAtLeast(sample.claim, 0)
        }).pipe(Effect.scoped),
      // Justified: one dev boot and one Chromium page, measured.
      120_000,
    )
  })
})
