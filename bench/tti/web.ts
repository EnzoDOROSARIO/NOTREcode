import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect } from 'effect'
import { chromium } from '@playwright/test'
import { mao, viewports } from '../../verification/src/scratch/drive.ts'
import { Scratch } from '../../verification/src/scratch/instance.ts'

const title = 'TTI benchmark thread'

const measure = async (url: string) => {
  const browser = await chromium.launch()
  try {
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
          })
          try {
            const start = performance.now()
            await page.goto(url, { waitUntil: 'commit' })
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
    return results
  } finally {
    await browser.close()
  }
}

const program = Effect.scoped(
  Effect.gen(function* () {
    const state = yield* Effect.acquireRelease(Scratch.up({ evidence: undefined, readyTimeoutMs: 180_000, turns: undefined }), started =>
      Scratch.down({ dir: started.dir, dryRun: false }).pipe(Effect.orDie),
    )
    const created = yield* mao({ state, args: ['threads', 'new', title] })
    if (created.exitCode !== 0) return yield* Effect.die(new Error('Could not create benchmark thread'))
    const results = yield* Effect.tryPromise(() => measure(state.url))
    yield* Effect.sync(() =>
      console.log(
        JSON.stringify({ unit: 'ms', note: 'Phone list includes opening Threads; fresh browser pages against one warm development server.', results }, null, 2),
      ),
    )
  }),
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
