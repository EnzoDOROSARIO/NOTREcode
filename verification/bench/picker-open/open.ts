import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { type Page, chromium } from '@playwright/test'

/**
 * The longest main-thread task while the composer's model picker opens a 300-model catalog and the keys and pointer
 * move through it, then while it reopens (owner round 13, r13-img4: the open read as a freeze). Drives an already
 * running page whose Copilot profile lists the catalog (README); each run is a fresh browser profile. One JSON line; no
 * timing assertion: the behaviour (a reopen lists the last catalog at once) is `apps/web/test/picker-open-perf.system.test.ts`.
 */

const lastRow = '#picker-list [data-value="choice:copilot:model-299"]'

/** Long tasks from now on, in the page's own `longtask` timeline. */
const watchLongTasks = (page: Page) =>
  page.evaluate(() => {
    const tasks: Array<number> = []
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) tasks.push(Math.round(entry.duration))
      document.body.dataset['longTasks'] = tasks.join(',')
    }).observe({ type: 'longtask' })
  })

/** The longest task since the last read, then forgets them. */
const takeLongest = async (page: Page) => {
  const list = await page.evaluate(() => {
    const read = document.body.dataset['longTasks'] ?? ''
    document.body.dataset['longTasks'] = ''
    return read
  })
  return Math.max(
    0,
    ...list
      .split(',')
      .filter(each => each !== '')
      .map(Number),
  )
}

const run = async (page: Page, url: string) => {
  await page.goto(url)
  await page.locator('#model-chip').waitFor({ state: 'visible', timeout: 30_000 })
  await watchLongTasks(page)
  await page.locator('#model-chip').click()
  await page.locator(lastRow).waitFor({ state: 'attached', timeout: 30_000 })
  for (let step = 0; step < 10; step += 1) await page.keyboard.press('ArrowDown')
  for (let index = 0; index < 10; index += 1) await page.locator('#picker-list [data-value]').nth(index).hover()
  const openMs = await takeLongest(page)
  await page.keyboard.press('Escape')
  await page.locator('#model-picker').waitFor({ state: 'detached', timeout: 10_000 })
  await page.locator('#model-chip').click()
  await page.locator(lastRow).waitFor({ state: 'attached', timeout: 30_000 })
  return { openMs, reopenMs: await takeLongest(page) }
}

const median = (values: ReadonlyArray<number>) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN

const measure = async (url: string, runs: number) => {
  const browser = await chromium.launch()
  try {
    const samples: Array<{ readonly openMs: number; readonly reopenMs: number }> = []
    for (let index = 0; index < runs; index += 1) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      try {
        samples.push(await run(await context.newPage(), url))
      } finally {
        await context.close()
      }
    }
    return {
      longestOpenMs: median(samples.map(sample => sample.openMs)),
      longestReopenMs: median(samples.map(sample => sample.reopenMs)),
      worstMs: Math.max(...samples.flatMap(sample => [sample.openMs, sample.reopenMs])),
    }
  } finally {
    await browser.close()
  }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const url = args[0]
  if (url === undefined) return yield* Effect.fail(new Error('Usage: node verification/bench/picker-open/open.ts <page url> [runs=5]'))
  const runs = Number(args[1] ?? 5)
  const results = yield* Effect.tryPromise(() => measure(url, runs))
  yield* Effect.sync(() => console.log(JSON.stringify({ unit: 'ms, longest long task (0 = none over 50 ms)', runs, ...results })))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
