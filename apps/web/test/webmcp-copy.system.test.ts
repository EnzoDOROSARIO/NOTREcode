import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { pairedTools, platform, seeText, type Viewport, webmcpBrowser } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * The WebMCP bar's copy control is an icon whose tip says Copied (owner round 13, R13-K). Screenshots:
 * `apps/web/artifacts/small-r13/` (`NOTRECODE_SCREENSHOTS=1`).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

describe('web: the WebMCP pairing bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the WebMCP bar copies the pairing id from an icon whose tip says Copied',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession('[]', { browserArgs: webmcpBrowser })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/small-r13`, { recursive: true }))
          const page = yield* open(desktop)
          yield* pairedTools(page, desktop)
          const copy = page.locator('[data-webmcp-pairing] button[data-tip]').first()
          assert.strictEqual(yield* Effect.promise(() => copy.innerText()), '', 'icon-only: no words on the bar')
          assert.strictEqual(yield* Effect.promise(() => copy.getAttribute('aria-label')), 'Copy pairing id')
          yield* Effect.promise(() => copy.hover())
          yield* seeText(page, '[data-shell-tip]', 'Copy pairing id')
          yield* Effect.promise(() => copy.click())
          yield* seeText(page, '[data-shell-tip]', 'Copied')
          assert.strictEqual(yield* Effect.promise(() => copy.getAttribute('aria-label')), 'Copied')
          yield* paths.shoot(page, 'small-r13/webmcp-desktop-01-copied.png')

          const small = yield* open(phone)
          yield* pairedTools(small, phone)
          const tap = small.locator('[data-webmcp-pairing] button[data-tip]').first()
          yield* Effect.promise(() => tap.tap())
          yield* seeText(small, '[data-shell-tip]', 'Copied')
          yield* paths.shoot(small, 'small-r13/webmcp-phone-01-copied.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
