import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { chromium } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { build } from 'vite'

/**
 * DD#27, reproduced on two real bundles (2026-12-12): a page from main `8a6ee224` service-views an open thread when the
 * server of main `f008b961` takes the port over. The page's manifest check named the new build ~970 ms after the
 * takeover and raised the reload card, but the transport had resubscribed the page's watches on the new socket first,
 * and the refused `threads.watch` / `messages.watch` drew as panel errors ~18 ms earlier. Since `62d39ffe` a refused
 * call holds and raises that card itself, so the panels keep what they drew.
 *
 * What that fix left: the card is offered once. The card's Later only puts it off, and a page whose contracts the
 * server still refuses has no other way to the matching build, so the next refused call has to offer it again.
 */
const fixture = `${import.meta.dirname}/fixtures/build-skew-offers`
const origin = 'http://skew-offers.test'

describe('a page whose server keeps refusing its contracts', () => {
  it.live(
    'offers the reload again on the next refused call after the person put it off',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-build-skew-offers-' })
        const dist = path.join(root, 'dist')
        yield* Effect.promise(() =>
          build({
            configFile: false,
            root: fixture,
            logLevel: 'silent',
            build: { outDir: dist, emptyOutDir: true, minify: false },
          }),
        )
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          opened => Effect.promise(() => opened.close()),
        )
        const page = yield* Effect.promise(() => browser.newPage())
        yield* Effect.promise(() =>
          page.route(`${origin}/**`, async route => {
            const pathname = new URL(route.request().url()).pathname
            const file = path.join(dist, pathname === '/' ? 'index.html' : pathname)
            const body = await Effect.runPromise(fs.readFile(file).pipe(Effect.option, Effect.provide(NodeServices.layer)))
            if (body._tag === 'None') return route.fulfill({ status: 404, body: 'not found' })
            await route.fulfill({ status: 200, body: Buffer.from(body.value), contentType: file.endsWith('.html') ? 'text/html' : 'text/javascript' })
          }),
        )
        yield* Effect.promise(() => page.goto(`${origin}/`))
        yield* Effect.promise(() => page.locator('#drift').waitFor())

        yield* Effect.promise(() => page.click('#drift'))
        yield* Effect.promise(() => page.locator('#updates', { hasText: '1' }).waitFor({ timeout: 5_000 }))
        // The person put that card off ("Later"): the drift stayed, so the next refusal offers it again.
        yield* Effect.promise(() => page.click('#drift'))
        yield* Effect.promise(() => page.locator('#updates', { hasText: '2' }).waitFor({ timeout: 5_000 }))
        assert.strictEqual(yield* Effect.promise(() => page.locator('#updates').innerText()), '2')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
