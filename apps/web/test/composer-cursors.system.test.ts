import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { openSession, platform, seeAttached, type Viewport } from './dev-session.ts'

/**
 * The caret overlay on a real engine (plan invite-collab C7): mounted standalone over a textarea, it draws one labelled
 * caret per session at the field's own geometry, moves it right with the offset, and follows the field's wrapping.
 * happy-dom cannot lay text out, so this is where the mirror measurement is proved.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('composer cursors in a real browser', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the overlay draws named carets at the field’s own geometry',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          // `/@fs/` serves the probe by absolute path from Vite, as the browser-only modules the page cannot import.
          const probe = `/@fs${path.join(import.meta.dirname, 'fixtures', 'composer-cursors-probe.ts')}`
          const { openAt } = yield* openSession('[]')
          const page = yield* openAt(desktop, '/')
          yield* seeAttached(page, 'body')
          // An expression string, not a function: vitest's transform rewrites `import()` in the test's own module.
          const failures = yield* Effect.promise(() => page.evaluate<ReadonlyArray<string>>(`import(${JSON.stringify(probe)}).then((probe) => probe.run())`))
          assert.deepStrictEqual(failures, [])
        }).pipe(Effect.scoped),
      // Justified: Chromium boots and Vite serves the page before the probe runs.
      60_000,
    )
  })
})
