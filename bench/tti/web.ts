import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { chromium } from '@playwright/test'
import { viewports } from '../../verification/src/scratch/drive.ts'
import { productionServer } from './production.ts'

const title = 'TTI benchmark thread'

const measure = async (url: string, tracePath: string) => {
  const browser = await chromium.launch()
  try {
    const login = await browser.newPage()
    await login.goto(url)
    await login.getByRole('textbox', { name: 'Message' }).waitFor({ state: 'visible' })
    const storageState = await login.context().storageState()
    await login.close()
    const origin = new URL(url).origin
    const results = []
    for (const name of ['desktop', 'phone'] as const) {
      const viewport = viewports[name]
      const metrics = []
      for (const metric of ['composer', 'list'] as const) {
        const samples = []
        for (let index = 0; index < 5; index++) {
          const page = await browser.newPage({
            viewport: { width: viewport.width, height: viewport.height },
            isMobile: viewport.touch,
            hasTouch: viewport.touch,
            storageState,
          })
          try {
            const start = performance.now()
            await page.goto(origin, { waitUntil: 'commit' })
            if (metric === 'composer') {
              const composer = page.getByRole('textbox', { name: 'Message' })
              await composer.fill('benchmark')
              if ((await composer.inputValue()) !== 'benchmark') throw new Error('Composer did not accept input')
            } else {
              if (name === 'phone') await page.getByText('Threads', { exact: true }).first().click()
              await page.getByText(title, { exact: true }).filter({ visible: true }).first().waitFor({ state: 'visible' })
            }
            samples.push(performance.now() - start)
          } finally {
            await page.close()
          }
        }
        const sorted = [...samples].sort((a, b) => a - b)
        metrics.push({ metric, samples, median: sorted[2], range: [sorted[0], sorted[4]] })
      }
      results.push({ viewport: name, metrics })
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState })
    try {
      await context.tracing.start({ screenshots: true, snapshots: true })
      const page = await context.newPage()
      await page.goto(origin)
      await page.getByRole('textbox', { name: 'Message' }).fill('benchmark')
      await context.tracing.stop({ path: tracePath })
    } finally {
      await context.close()
    }
    return results
  } finally {
    await browser.close()
  }
}

const program = Effect.scoped(
  Effect.gen(function* () {
    const args = yield* (yield* Stdio.Stdio).args
    const entry = args[0]
    if (entry === undefined) return yield* Effect.fail(new Error('Usage: node bench/tti/web.ts <absolute built mao.mjs path>'))
    const state = yield* productionServer(entry)
    const results = yield* Effect.tryPromise(() => measure(state.url, `${state.root}/tti-trace.zip`))
    yield* Effect.sync(() =>
      console.log(
        JSON.stringify({ unit: 'ms', note: 'Phone list includes opening Threads; fresh browser pages against one warm production server.', results }, null, 2),
      ),
    )
  }),
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
