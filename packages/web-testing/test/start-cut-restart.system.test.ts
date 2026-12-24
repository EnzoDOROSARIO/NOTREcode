import { assert, describe, it } from '@effect/vitest'
import { type Browser, chromium, type Page } from '@playwright/test'
import { Effect, Exit, FileSystem, Path, Schedule, Scope } from 'effect'
import { platform, servedBundle, setupLeft, startOwnedServe } from '../src/index.ts'

/**
 * The server stops while a page fetches its own code: a real stop, on a real port that then answers nobody. The page is
 * never empty and starts by itself on the server that comes back.
 */
const openHeld = async (options: { readonly browser: Browser; readonly url: string; readonly held: RegExp; readonly until: Promise<void> }) => {
  const context = await options.browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  let asked = () => {}
  const reached = new Promise<void>(resolve => {
    asked = resolve
  })
  await page.route(options.held, async route => {
    asked()
    await options.until
    await route.continue()
  })
  await page.goto(options.url, { waitUntil: 'commit' })
  await reached
  return page
}

const started = (page: Page) => page.locator('[role="tab"]').first().waitFor({ timeout: 60_000 })

describe('web: the server stops while a page fetches its code', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the page says so and starts by itself once a server is back, and the server logs the count',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-start-cut-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(home, 'config.json'), `${JSON.stringify(setupLeft({}), null, 2)}\n`)
          const bundle = path.join(yield* servedBundle, 'notre.mjs')
          const options = { bundle, home, cwd: project, env: { NOTRECODE_SHARED_SERVER: 'off' } }
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )

          const firstScope = yield* Scope.make()
          const first = yield* startOwnedServe(options).pipe(Scope.provide(firstScope))
          let stopped = () => {}
          const until = new Promise<void>(resolve => {
            stopped = resolve
          })
          const held = (files: RegExp) => Effect.promise(() => openHeld({ browser, url: first.url, held: files, until }))
          const [noFirstModule, noViews, noScript] = yield* Effect.all(
            [held(/\/assets\/index-[^/]*\.js$/u), held(/\/assets\/page-views-[^/]*\.js$/u), held(/\/theme-boot\.js$|\/assets\/index-[^/]*\.js$/u)],
            { concurrency: 'unbounded' },
          )
          yield* Scope.close(firstScope, Exit.void)
          stopped()

          yield* Effect.promise(async () => {
            for (const page of [noFirstModule, noViews]) await page.locator('[data-start-failed]').waitFor()
            // Not one script arrived: the document itself says so.
            await noScript.getByText('The page has not started yet.').waitFor()
          })

          const second = yield* startOwnedServe({ ...options, port: Number(new URL(first.url).port) })
          yield* Effect.promise(() => Promise.all([noFirstModule, noViews].map(started)))
          yield* second.stderr.pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: text => text.includes('page code did not arrive: ') }),
            Effect.timeout('10 seconds'),
          )

          // A newer build is served and the document's own file is gone: the server answers 404 for it.
          const newer = yield* Effect.promise(async () => {
            const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
            const page = await context.newPage()
            await page.route(
              url => url.pathname === '/',
              async route => {
                const response = await route.fetch()
                await route.fulfill({ response, body: (await response.text()).replace(/\/assets\/index-[\w-]+\.js/u, '/assets/index-00000000.js') })
              },
              { times: 1 },
            )
            const gone = page.waitForResponse(response => response.url().endsWith('/assets/index-00000000.js'))
            await page.goto(second.url, { waitUntil: 'commit' })
            assert.strictEqual((await gone).status(), 404)
            await started(page)
            return page
          })

          // A field on the page may hold what a person typed: the page keeps it and leaves the reload to them.
          yield* Effect.promise(async () => {
            await newer.evaluate(() => {
              const field = document.createElement('textarea')
              field.id = 'typed-here'
              document.getElementById('app')?.append(field)
            })
            await newer.locator('#typed-here').fill('not saved yet')
            await newer.evaluate(() => dispatchEvent(new CustomEvent('notrecode:start-cut', { cancelable: true, detail: '/assets/late-00000000.js' })))
            await newer.getByText('Reload the page once you have kept what you typed.').waitFor()
            assert.strictEqual(await newer.locator('#typed-here').inputValue(), 'not saved yet')
          })
        }).pipe(Effect.scoped),
      // Starts the built server twice and a browser; a cut start tries for 8 s, and the document speaks after 10 s.
      240_000,
    )
  })
})
