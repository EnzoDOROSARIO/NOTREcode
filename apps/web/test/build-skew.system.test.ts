import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { chromium } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { build } from 'vite'

/**
 * mao-live restarted on a new build while the owner's page stayed open, and the next view he opened said "This view could
 * not load (TypeError: Failed to fetch dynamically imported module: …/assets/thread-list-….js). Reload the page": the
 * old build's chunks were gone. The page now checks the served build when a lazy import fails and reloads onto the new
 * one, once, at a quiet moment, keeping its address.
 *
 * Two real Vite builds of one page, served to a real Chromium from whichever build is current: the test swaps the build
 * under the open page, as `mao serve` restarting on a new checkout does. 30 s: two builds and one reload.
 */
const fixture = `${import.meta.dirname}/fixtures/build-skew`
const origin = 'http://skew.test'

const contentTypeOf = (file: string) => (file.endsWith('.html') ? 'text/html' : 'text/javascript')

const built = (outDir: string, name: string) =>
  Effect.promise(() =>
    build({
      configFile: false,
      root: fixture,
      logLevel: 'silent',
      define: { BUILD: JSON.stringify(name) },
      build: { outDir, emptyOutDir: true, minify: false },
    }),
  )

describe('a page whose build is replaced under it', () => {
  it.live(
    'reloads onto the new build when a lazy view fails, keeping its address, instead of showing the error',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-build-skew-' })
        const builds = { A: path.join(root, 'a'), B: path.join(root, 'b') }
        yield* built(builds.A, 'A')
        yield* built(builds.B, 'B')
        let served = builds.A

        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          opened => Effect.promise(() => opened.close()),
        )
        const page = yield* Effect.promise(() => browser.newPage())
        const errors: Array<string> = []
        page.on('pageerror', error => errors.push(error.message))
        let navigations = 0
        page.on('framenavigated', frame => {
          if (frame === page.mainFrame()) navigations += 1
        })
        yield* Effect.promise(() =>
          page.route(`${origin}/**`, async route => {
            const pathname = new URL(route.request().url()).pathname
            const file = path.join(served, pathname === '/' ? 'index.html' : pathname)
            const body = await Effect.runPromise(fs.readFile(file).pipe(Effect.option, Effect.provide(NodeServices.layer)))
            if (body._tag === 'None') return route.fulfill({ status: 404, body: 'not found' })
            await route.fulfill({ status: 200, body: Buffer.from(body.value), contentType: contentTypeOf(file) })
          }),
        )

        yield* Effect.promise(() => page.goto(`${origin}/?thread=t1#panel`))
        yield* Effect.promise(() => page.locator('#build', { hasText: 'build A' }).waitFor())
        navigations = 0

        // `mao serve` restarted on another build: build A's chunks are gone.
        served = builds.B
        yield* Effect.promise(() => page.click('#open'))
        yield* Effect.promise(() => page.locator('#build', { hasText: 'build B' }).waitFor({ timeout: 10_000 }))
        assert.strictEqual(navigations, 1, 'the page reloaded once')
        assert.strictEqual(page.url(), `${origin}/?thread=t1#panel`, 'the reload kept the address')

        yield* Effect.promise(() => page.click('#open'))
        yield* Effect.promise(() => page.locator('#view', { hasText: 'view B' }).waitFor())
        assert.deepStrictEqual(errors, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
