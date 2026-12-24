import { assert, describe, it } from '@effect/vitest'
import { chromium, type Route } from '@playwright/test'
import { Effect } from 'effect'

/**
 * What the page's retry of a failed chunk rests on (`chunk-tries.ts`): whether the browser asks the network again for an
 * `import()` that failed while the server was away. The page and its modules are answered here, so no server or timing
 * takes part: each case fails a named request once, then answers it.
 */
const origin = 'http://retry.test'

const script = (body: string) => ({ status: 200, contentType: 'text/javascript', body })

const cases = [
  { name: 'the module itself was cut off', failing: '/direct.js', load: '/direct.js', fail: (route: Route) => route.abort('connectionrefused') },
  { name: 'a module it imports was cut off', failing: '/part.js', load: '/whole.js', fail: (route: Route) => route.abort('connectionrefused') },
  { name: 'the module answered 503', failing: '/direct.js', load: '/direct.js', fail: (route: Route) => route.fulfill({ status: 503, body: '' }) },
]

describe('web: a failed import() is asked again', () => {
  it.live(
    'the second import() of the same address reaches the network and loads',
    () =>
      Effect.gen(function* () {
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          instance => Effect.promise(() => instance.close()),
        )
        const outcomes = yield* Effect.forEach(cases, each =>
          Effect.promise(async () => {
            const page = await browser.newPage()
            let asked = 0
            await page.route(`${origin}/**`, route => {
              const path = new URL(route.request().url()).pathname
              if (path === each.failing) {
                asked += 1
                if (asked === 1) return each.fail(route)
              }
              if (path === '/whole.js') return route.fulfill(script(`export { value } from './part.js'`))
              if (path === '/direct.js' || path === '/part.js') return route.fulfill(script('export const value = 1'))
              return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>retry</title>' })
            })
            await page.goto(`${origin}/`)
            // As text: the test runner rewrites an `import()` written here into its own.
            const load = () => page.evaluate(`import('${each.load}').then(() => 'loaded', () => 'failed')`)
            const outcome = { name: each.name, first: await load(), second: await load(), asked }
            await page.close()
            return outcome
          }),
        )
        assert.deepStrictEqual(
          outcomes,
          cases.map(each => ({ name: each.name, first: 'failed', second: 'loaded', asked: 2 })),
        )
      }).pipe(Effect.scoped),
    // Starts a browser.
    60_000,
  )
})
