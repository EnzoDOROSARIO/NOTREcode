import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { type Browser, type BrowserContext, chromium } from '@playwright/test'

/**
 * When the rail's count pills (Notifications 31, Update 9: `PanelKind.badge`) appear against the page's first paint, and
 * whether their arrival moves anything (owner r70 #3: they came 1–2 s after the page drew). Drives an already running
 * page (a scratch instance's URL); each run is a fresh browser profile's first visit, then its reload with the
 * profile's storage kept, as a person reopening the tab. One JSON line; no timing assertion.
 */

interface BadgeProbe {
  readonly paints: Record<string, number>
  /** The first frame with a count pill in the DOM, and the first frame with the rail drawn. */
  badgeAt: number | undefined
  railAt: number | undefined
  /** Layout shift recorded after the first contentful paint: a pill that pushes its row moves this. */
  shift: number
}

declare global {
  var __badges: BadgeProbe | undefined
}

/** Runs in the page before its own scripts. */
const probe = () => {
  const state: BadgeProbe = { paints: {}, badgeAt: undefined, railAt: undefined, shift: 0 }
  globalThis.__badges = state
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) state.paints[entry.name] = entry.startTime
  }).observe({ type: 'paint', buffered: true })
  new PerformanceObserver(list => {
    for (const entry of list.getEntries())
      if ('value' in entry && typeof entry.value === 'number' && !('hadRecentInput' in entry && entry.hadRecentInput === true)) state.shift += entry.value
  }).observe({ type: 'layout-shift', buffered: true })
  const watch = () => {
    if (state.railAt === undefined && document.querySelector('[data-wb-rail-item], [data-wb-rail]') !== null) state.railAt = performance.now()
    if (state.badgeAt === undefined && document.querySelector('[data-wb-badge], [data-badge]') !== null) state.badgeAt = performance.now()
    if (state.badgeAt === undefined || state.railAt === undefined) requestAnimationFrame(watch)
  }
  requestAnimationFrame(watch)
}

interface Sample {
  readonly fcpMs: number
  readonly railMs: number
  readonly badgeMs: number
  readonly shift: number
}

const readSample = (): Sample => {
  const state = globalThis.__badges ?? { paints: {}, badgeAt: undefined, railAt: undefined, shift: 0 }
  return {
    fcpMs: state.paints['first-contentful-paint'] ?? Number.NaN,
    railMs: state.railAt ?? Number.NaN,
    badgeMs: state.badgeAt ?? Number.NaN,
    shift: Math.round(state.shift * 1000) / 1000,
  }
}

const visit = async (context: BrowserContext, url: string, reload: boolean): Promise<Sample> => {
  const page = context.pages()[0] ?? (await context.newPage())
  if (reload) await page.reload({ waitUntil: 'commit' })
  else await page.goto(url, { waitUntil: 'commit' })
  await page.locator('[data-wb-badge], [data-badge]').first().waitFor({ state: 'attached', timeout: 30_000 })
  // Let a late pill or a late shift land before reading.
  await page.waitForTimeout(1500)
  return await page.evaluate(readSample)
}

const median = (samples: ReadonlyArray<Sample>, pick: (sample: Sample) => number) => {
  const sorted = samples.map(pick).toSorted((a, b) => a - b)
  return Math.round((sorted[Math.floor(sorted.length / 2)] ?? Number.NaN) * 1000) / 1000
}

const summarize = (samples: ReadonlyArray<Sample>) => ({
  fcpMs: median(samples, sample => sample.fcpMs),
  railMs: median(samples, sample => sample.railMs),
  badgeMs: median(samples, sample => sample.badgeMs),
  badgeAfterRailMs: median(samples, sample => sample.badgeMs - sample.railMs),
  shift: median(samples, sample => sample.shift),
})

const measure = async (url: string, runs: number) => {
  const browser: Browser = await chromium.launch()
  try {
    const first: Sample[] = []
    const reopened: Sample[] = []
    for (let index = 0; index < runs; index++) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      await context.addInitScript(probe)
      try {
        first.push(await visit(context, url, false))
        reopened.push(await visit(context, url, true))
      } finally {
        await context.close()
      }
    }
    return { first: summarize(first), reopened: summarize(reopened) }
  } finally {
    await browser.close()
  }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const url = args[0]
  if (url === undefined) return yield* Effect.fail(new Error('Usage: node verification/bench/web-badges/badges.ts <page url> [runs=5]'))
  const runs = Number(args[1] ?? 5)
  const results = yield* Effect.tryPromise(() => measure(url, runs))
  yield* Effect.sync(() => console.log(JSON.stringify({ unit: 'ms from navigation start; shift: layout-shift score', runs, ...results })))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
