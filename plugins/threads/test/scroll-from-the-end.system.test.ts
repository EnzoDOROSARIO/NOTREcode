import { chromium } from '@playwright/test'
import { ScrollPlace } from '@notrecode/web-plugin/scroll-place'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'

/**
 * Why the timeline writes its scroll offset when rows are drawn above the reader (owner, 2026-12-25: "sometimes the scroll
 * suddenly jumps a tiny bit too far"), on the smallest page that shows it: a list that scrolls from its end, a turn of the
 * wheel the page has not drawn yet, and rows drawn above. A turn the page drew before the rows came is taken again, so the
 * result never depends on how fast the machine is.
 */
const list = `<!doctype html><style>
body { margin: 0 }
#box { height: 600px; overflow-y: auto; display: flex; flex-direction: column-reverse }
#rows { flex: none }
</style><div id="box"><div id="rows">${'<div style="height: 500px">row</div>'.repeat(40)}</div></div>`

describe('a list that scrolls from its end', () => {
  it.live(
    'keeps the text in place when rows are drawn above it just after a turn of the wheel, if its offset is written',
    () =>
      Effect.gen(function* () {
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          browser => Effect.promise(() => browser.close()),
        )
        const moved = Effect.fn('list scrolled')(function* (height: number, after: string) {
          const context = yield* Effect.promise(() => browser.newContext({ viewport: { width: 800, height: 600 } }))
          const page = yield* Effect.promise(() => context.newPage())
          yield* Effect.promise(() => page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: list })))
          const clock = yield* Effect.promise(() => context.newPage())
          // Answered once the browser has drawn, which it does while the page is held on the request.
          yield* Effect.promise(() =>
            page.route('**/browser-drew', async route => {
              await clock.evaluate(async () => {
                for (let count = 0; count < 3; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
              })
              await route.fulfill({ body: '' })
            }),
          )
          yield* Effect.promise(() => page.goto('http://list.test/'))
          yield* Effect.promise(() => page.mouse.move(400, 300))
          let by: number | undefined
          for (let tries = 0; tries < 20 && by === undefined; tries += 1) {
            yield* Effect.promise(() =>
              page.evaluate(async () => {
                const box = document.querySelector('#box')
                const read = document.querySelector('#rows')?.children[20]
                if (box === null || read === undefined) throw new Error('no list')
                box.scrollTop += read.getBoundingClientRect().top - 200
                for (let count = 0; count < 20; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
              }),
            )
            yield* Effect.promise(() => page.mouse.wheel(0, -30))
            by = yield* Effect.promise(() =>
              page.evaluate(
                async ({ height, after }) => {
                  const box = document.querySelector('#box')
                  const rows = document.querySelector('#rows')
                  const read = rows?.children[20]
                  if (box === null || rows === null || read === undefined) throw new Error('no list')
                  if (Math.round(read.getBoundingClientRect().top) !== 200) return undefined
                  const held = new XMLHttpRequest()
                  held.open('GET', '/browser-drew', false)
                  held.send()
                  const row = document.createElement('div')
                  row.style.height = `${String(height)}px`
                  rows.prepend(row)
                  box.getBoundingClientRect()
                  // The repair as the timeline runs it, from its own source.
                  if (after !== '') new Function('box', `(${after})(box)`)(box)
                  for (let count = 0; count < 20; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
                  return Math.round(read.getBoundingClientRect().top - 200)
                },
                { height, after },
              ),
            )
          }
          yield* Effect.promise(() => context.close())

          return by
        })
        const pin = ScrollPlace.pin.toString()
        const seen = {
          page: { bare: yield* moved(40_000, ''), pinned: yield* moved(40_000, pin) },
          row: { bare: yield* moved(120, ''), pinned: yield* moved(120, pin) },
        }
        // Bare is what the browser does by itself: once it reads 30 there, the write is not needed any more.
        assert.deepStrictEqual(seen, { page: { bare: 40_030, pinned: 30 }, row: { bare: 150, pinned: 30 } })
      }).pipe(Effect.scoped),
    30_000,
  )
})
