import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * What sharing a session would save: one dev boot, then three pages on it, each timed from the call to a read of the drawn
 * page. Three system tests that each opened their own session pay three boots and three cold page loads; three cases of
 * one file could pay one boot and one cold load, then a warm page each.
 *
 * A probe, not a guard: the numbers are the output, and it asserts only that each page was timed.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('a session shared by three pages', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one dev boot, then three pages timed from their open to their read',
      () =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis
          const session = yield* openSession('[]')
          const booted = yield* Clock.currentTimeMillis
          const pages: Array<number> = []
          for (let index = 0; index < 3; index += 1) {
            const opened = yield* Clock.currentTimeMillis
            const page = yield* session.open(desktop)
            yield* Effect.promise(() => page.locator('#threads').first().waitFor({ state: 'attached', timeout: 60_000 }))
            const drawn = yield* Clock.currentTimeMillis
            const threads = yield* Effect.promise(() => page.locator('#threads').count())
            assert.isAbove(threads, 0, 'the page drew its thread list')
            pages.push(drawn - opened)
          }
          const boot = booted - started
          console.log(`[shared] ${JSON.stringify({ boot, pages })}`)
          assert.isAbove(boot, 0, 'the dev server took some time to boot')
          for (const page of pages) assert.isAbove(page, 0, 'a page took some time to draw')
        }).pipe(Effect.scoped),
      // Justified: one dev boot and three Chromium pages, each measured.
      240_000,
    )
  })
})
