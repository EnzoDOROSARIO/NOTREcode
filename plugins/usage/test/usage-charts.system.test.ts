import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { sceneCapture, writeScreenshotReported } from '@notrecode/web-plugin/testing'

const { captureLink, captureViewport, capturing, sceneClock, serveSandbox } = sceneCapture

/**
 * The "Usage over time" chart over 30 days and over a year, in Chromium on the `usage-chart-month` and
 * `usage-chart-year` scenes. Only a browser's layout shows what went wrong here: a year's bars were drawn with no width
 * on a phone, and the dates under a long chart were cut. `NOTRECODE_SCREENSHOTS=1` writes the chart at both widths to
 * `plugins/usage/artifacts/usage-panel/*-06-chart-*`.
 */

const charts = [
  { scene: 'usage-chart-month', range: '30d', columns: 30 },
  { scene: 'usage-chart-year', range: '1y', columns: 365 },
] as const

interface Seen {
  readonly bars: number
  readonly hiddenBars: number
  readonly dated: boolean
  readonly cutDates: ReadonlyArray<string>
}

/** What of the chart a person cannot see: bars with no width or past the plot's edge, and dates cut short. */
const hiddenInChart = (page: Page): Effect.Effect<Seen> =>
  Effect.promise(() =>
    page.locator('#usage-chart').evaluate(element => {
      const columns = [...element.querySelectorAll('[data-part="chart-column"]')]
      const edge = columns[0]?.parentElement?.getBoundingClientRect().right ?? 0
      const bars = columns.flatMap(column => [...column.querySelectorAll('[style*="height"]')].slice(0, 1)).map(bar => bar.getBoundingClientRect())
      const labels = [...element.querySelectorAll('[data-part="chart-labels"] > *')].filter(label => label.textContent !== '')
      return {
        bars: bars.length,
        hiddenBars: bars.filter(bar => bar.width === 0 || bar.right > edge + 1).length,
        dated: labels.length > 0,
        cutDates: labels.filter(label => label.scrollWidth > label.clientWidth).map(label => label.textContent),
      }
    }),
  )

const shot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!capturing) return
    const path = yield* Path.Path
    // The viewer's own way back floats over a phone page, on the chart's first date.
    const bytes = yield* Effect.promise(() => page.locator('#usage-chart').screenshot({ animations: 'disabled', style: '#scene-back { display: none }' }))
    yield* writeScreenshotReported({ file: path.join(import.meta.dirname, '..', 'artifacts', 'usage-panel', name), bytes })
  })

describe('web: the Usage chart', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'shows every bar and every whole date of a month and of a year, at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const sandbox = yield* serveSandbox()
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          // Every width and length is measured before the one assertion, so a failure names all of them.
          const found: Record<string, Seen> = {}
          const wanted: Record<string, Seen> = {}
          for (const viewport of ['1280', '390'] as const) {
            for (const { scene, range, columns } of charts) {
              const page = yield* Effect.promise(async () => {
                const opened = await browser.newPage({ viewport: captureViewport(viewport), reducedMotion: 'reduce', colorScheme: 'dark' })
                await opened.clock.setFixedTime(sceneClock)
                await opened.goto(`${sandbox.url}${captureLink(scene, viewport)}`)
                const drawn = opened.locator('#scene-frame[data-scene-mount="mounted"], #scene-refusal')
                await drawn.waitFor({ state: 'attached' })
                if ((await drawn.getAttribute('id')) === 'scene-refusal') throw new Error(await drawn.innerText())
                return opened
              })
              found[`${range} at ${viewport} px`] = yield* hiddenInChart(page)
              wanted[`${range} at ${viewport} px`] = { bars: columns, hiddenBars: 0, dated: true, cutDates: [] }
              yield* shot(page, `${viewport === '390' ? 'phone' : 'desktop'}-06-chart-${range}.png`)
              yield* Effect.promise(() => page.close())
            }
          }
          assert.deepStrictEqual(found, wanted)
        }).pipe(Effect.scoped),
      // Justified: one build of the scene viewer and a real browser over four pages.
      90_000,
    )
  })
})
