import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { type Browser, type BrowserContext, chromium } from '@playwright/test'
import { productionServer } from './production.ts'

/**
 * Time to first interaction of the served web page: navigation start → the composer accepts typing, cold (a fresh
 * browser profile: no HTTP cache, no service worker) and warm (the same profile's next visit), on this machine and in
 * throttled phone profiles. The page reports its own timings: navigation timing, first contentful paint, every long
 * task, the first frame with the composer in the DOM, and the requests it made before that. A Playwright `fill` then
 * proves the composer took the text.
 */

interface Profile {
  readonly name: string
  readonly viewport: { readonly width: number; readonly height: number }
  readonly mobile: boolean
  /** Chromium's CPU slowdown factor; 1 is this machine. */
  readonly cpu: number
  /** Round trip in ms, throughput in bytes per second; `undefined` is the loopback as is. */
  readonly network?: { readonly latency: number; readonly down: number; readonly up: number }
}

const kbit = (value: number) => (value * 1024) / 8

const profiles: ReadonlyArray<Profile> = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, mobile: false, cpu: 1 },
  // A mid-range phone on the same Wi-Fi as the machine serving it.
  { name: 'phone-wifi', viewport: { width: 390, height: 844 }, mobile: true, cpu: 4, network: { latency: 20, down: kbit(30_000), up: kbit(15_000) } },
  // Lighthouse's mobile profile: 4× CPU, 150 ms RTT, 1.6 Mbit/s down, 750 kbit/s up.
  { name: 'phone-4g', viewport: { width: 390, height: 844 }, mobile: true, cpu: 4, network: { latency: 150, down: kbit(1638.4), up: kbit(750) } },
]

/** What the page records about its own load, kept on the page's global for `readSample`. */
interface TtiProbe {
  readonly longTasks: Array<{ readonly start: number; readonly duration: number }>
  readonly paints: Record<string, number>
  composerAt: number | undefined
}

declare global {
  var __tti: TtiProbe | undefined
}

/** Runs in the page before its own scripts: records long tasks and the first frame the composer can take input. */
const probe = () => {
  const state: TtiProbe = { longTasks: [], paints: {}, composerAt: undefined }
  globalThis.__tti = state
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) state.longTasks.push({ start: entry.startTime, duration: entry.duration })
  }).observe({ type: 'longtask', buffered: true })
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) state.paints[entry.name] = entry.startTime
  }).observe({ type: 'paint', buffered: true })
  const ready = () => {
    const field = document.querySelector('[data-part="composer-editor"]')
    if (field === null || state.composerAt !== undefined) return
    const box = field.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || field.hasAttribute('disabled') || field.getAttribute('aria-disabled') === 'true') return
    state.composerAt = performance.now()
  }
  const watch = () => {
    ready()
    if (state.composerAt === undefined) requestAnimationFrame(watch)
  }
  requestAnimationFrame(watch)
}

interface Sample {
  readonly wallMs: number
  readonly composerMs: number
  readonly fcpMs: number
  readonly responseStartMs: number
  readonly domContentLoadedMs: number
  readonly longTasks: number
  readonly longTaskMs: number
  readonly blockingMs: number
  readonly requests: number
  readonly transferKb: number
}

const readSample = (wallMs: number) => {
  const state = globalThis.__tti ?? { longTasks: [], paints: {}, composerAt: undefined }
  const composer = state.composerAt ?? Number.NaN
  const navigation = performance.getEntriesByType('navigation').find(entry => entry instanceof PerformanceNavigationTiming)
  const before = state.longTasks.filter(task => task.start < composer)
  const resources = performance
    .getEntriesByType('resource')
    .filter(entry => entry instanceof PerformanceResourceTiming)
    .filter(entry => entry.startTime < composer)
  return {
    wallMs,
    composerMs: composer,
    fcpMs: state.paints['first-contentful-paint'] ?? Number.NaN,
    responseStartMs: navigation?.responseStart ?? Number.NaN,
    domContentLoadedMs: navigation?.domContentLoadedEventEnd ?? Number.NaN,
    longTasks: before.length,
    longTaskMs: before.reduce((sum, task) => sum + task.duration, 0),
    blockingMs: before.reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0),
    requests: resources.length,
    transferKb: (resources.reduce((sum, entry) => sum + entry.transferSize, navigation?.transferSize ?? 0) / 1024) | 0,
  }
}

const throttle = async (context: BrowserContext, page: Awaited<ReturnType<BrowserContext['newPage']>>, profile: Profile) => {
  const cdp = await context.newCDPSession(page)
  if (profile.cpu !== 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu })
  if (profile.network !== undefined) {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: profile.network.latency,
      downloadThroughput: profile.network.down,
      uploadThroughput: profile.network.up,
    })
  }
}

const visit = async (context: BrowserContext, origin: string, profile: Profile): Promise<Sample> => {
  const page = await context.newPage()
  try {
    await throttle(context, page, profile)
    const start = performance.now()
    await page.goto(origin, { waitUntil: 'commit' })
    const composer = page.getByRole('combobox', { name: 'Message' })
    await composer.fill('benchmark', { timeout: 60_000 })
    if ((await composer.textContent())?.trim() !== 'benchmark') throw new Error('Composer did not accept input')
    const wallMs = performance.now() - start
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    return await page.evaluate(readSample, wallMs)
  } finally {
    await page.close()
  }
}

const summarize = (samples: ReadonlyArray<Sample>) => {
  const median = (pick: (sample: Sample) => number) => {
    const sorted = samples.map(pick).toSorted((a, b) => a - b)
    return Math.round(sorted[Math.floor(sorted.length / 2)] ?? Number.NaN)
  }
  const range = (pick: (sample: Sample) => number) => {
    const sorted = samples.map(pick).toSorted((a, b) => a - b)
    return [Math.round(sorted[0] ?? Number.NaN), Math.round(sorted.at(-1) ?? Number.NaN)]
  }
  return {
    composerMs: median(sample => sample.composerMs),
    composerRange: range(sample => sample.composerMs),
    wallMs: median(sample => sample.wallMs),
    fcpMs: median(sample => sample.fcpMs),
    responseStartMs: median(sample => sample.responseStartMs),
    domContentLoadedMs: median(sample => sample.domContentLoadedMs),
    longTasks: median(sample => sample.longTasks),
    longTaskMs: median(sample => sample.longTaskMs),
    blockingMs: median(sample => sample.blockingMs),
    requests: median(sample => sample.requests),
    transferKb: median(sample => sample.transferKb),
  }
}

const measure = async (url: string, runs: number, only: ReadonlyArray<string>) => {
  const browser: Browser = await chromium.launch()
  try {
    const login = await browser.newPage()
    await login.goto(url)
    await login.getByRole('combobox', { name: 'Message' }).waitFor({ state: 'visible' })
    const storageState = await login.context().storageState()
    await login.close()
    const origin = new URL(url).origin
    const results = []
    for (const profile of profiles.filter(profile => only.length === 0 || only.includes(profile.name))) {
      const options = { viewport: profile.viewport, isMobile: profile.mobile, hasTouch: profile.mobile, storageState }
      const cold: Sample[] = []
      const warm: Sample[] = []
      for (let index = 0; index < runs; index++) {
        const context = await browser.newContext(options)
        await context.addInitScript(probe)
        try {
          cold.push(await visit(context, origin, profile))
          warm.push(await visit(context, origin, profile))
        } finally {
          await context.close()
        }
      }
      results.push({ profile: profile.name, cold: summarize(cold), warm: summarize(warm) })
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
    if (entry === undefined)
      return yield* Effect.fail(new Error('Usage: node verification/bench/tti/web.ts <absolute built notre.mjs path> [runs=5] [profile,…]'))
    const runs = Number(args[1] ?? 5)
    const only = (args[2] ?? '').split(',').filter(name => name !== '')
    const state = yield* productionServer(entry)
    const results = yield* Effect.tryPromise(() => measure(state.url, runs, only))
    yield* Effect.sync(() =>
      console.log(
        JSON.stringify(
          {
            unit: 'ms from navigation start (wallMs: from page.goto to the filled composer, seen from Node)',
            runs,
            note: 'cold: a fresh browser profile; warm: its next visit, HTTP cache and service worker in place. Medians.',
            results,
          },
          null,
          2,
        ),
      ),
    )
  }),
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
