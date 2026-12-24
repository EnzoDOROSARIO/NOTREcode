import { chromium, type Browser } from '@playwright/test'

/**
 * Frames a theme's decoration draws, measured from a browser trace: `node verification/bench/theme-frames/frames.ts --url <web url>
 * [--seconds 6] [--width 1280 --height 800 --dpr 2] [--cpu 4] [--software] [--shot <file.png>] [--label <text>]`.
 * The page is whatever theme the installation paints (`notre config set web.theme …` first). One JSON line.
 *
 * Playwright's headless Chromium draws on SwiftShader, a CPU rasteriser: the configuration a Linux Chrome on a
 * blocklisted driver runs, and the default here (`software`). `--gpu` asks for the real GPU (ANGLE Metal on macOS,
 * the blocklist ignored elsewhere); `--cpu 4` adds DevTools' CPU throttling on top. A frame is one `OffscreenCanvas`
 * commit from the scene's worker.
 */
const args = globalThis.process?.argv.slice(2) ?? []
const flag = (name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}
const has = (name: string) => args.includes(`--${name}`)

const url = flag('url')
if (url === undefined) throw new Error('Pass --url <the web url `scratch up` printed>.')
const seconds = Number(flag('seconds') ?? 6)
const width = Number(flag('width') ?? 1280)
const height = Number(flag('height') ?? 800)
const dpr = Number(flag('dpr') ?? 2)
const cpu = Number(flag('cpu') ?? 1)
const gpu = has('gpu')
const shot = flag('shot')

interface TraceEvent {
  readonly name: string
  readonly ph: string
  readonly pid: number
  readonly tid: number
  readonly ts: number
  readonly dur?: number
  readonly tdur?: number
  readonly args?: { readonly name?: string }
}

const launch = (): Promise<Browser> =>
  chromium.launch({
    args: gpu ? ['--enable-gpu', '--ignore-gpu-blocklist', ...(globalThis.process?.platform === 'darwin' ? ['--use-angle=metal'] : [])] : [],
  })

const browser = await launch()
try {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr })
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForFunction(() => document.querySelector('[data-thread-panel]') !== null, undefined, { timeout: 60_000 })
  // The decoration, its worker and its first frames settle before the trace.
  await page.waitForTimeout(3000)
  const session = await context.newCDPSession(page)
  if (cpu > 1) await session.send('Emulation.setCPUThrottlingRate', { rate: cpu })
  const decoration = await page.evaluate(() => {
    const host = document.getElementById('notre-theme-decoration')
    const canvas = host?.querySelector<HTMLCanvasElement>('canvas[data-theme-scene-canvas]') ?? host?.querySelector('canvas')
    return {
      theme: document.documentElement.dataset['theme'] ?? '',
      scheme: document.documentElement.dataset['scheme'] ?? '',
      decorated: host !== null && host !== undefined,
      canvas: canvas === null || canvas === undefined ? undefined : { width: canvas.width, height: canvas.height },
    }
  })
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel', 'blink', 'cc', 'gpu', 'viz'] })
  await page.waitForTimeout(seconds * 1000)
  const buffer = await browser.stopTracing()
  if (shot !== undefined) await page.screenshot({ path: shot })
  const events: ReadonlyArray<TraceEvent> = JSON.parse(buffer.toString()).traceEvents
  const threads = new Map<string, string>()
  for (const event of events) if (event.name === 'thread_name' && event.args?.name !== undefined) threads.set(`${event.pid}:${event.tid}`, event.args.name)
  const pushes = events.filter(event => event.name === 'OffscreenCanvas::PushFrame')
  // The recording's own window: the first and last task the page's main thread ran, not the trace's setup around it.
  const main = events.filter(event => threads.get(`${event.pid}:${event.tid}`) === 'CrRendererMain' && event.ph === 'X' && event.ts > 0)
  const span = Math.max(1, (Math.max(...main.map(event => event.ts + (event.dur ?? 0))) - Math.min(...main.map(event => event.ts))) / 1e6)
  // Busy share of a core per named thread: top-level tasks' thread time over the trace.
  const busy = new Map<string, number>()
  for (const event of events) {
    if (event.ph !== 'X' || (event.name !== 'ThreadControllerImpl::RunTask' && event.name !== 'RunTask')) continue
    const name = threads.get(`${event.pid}:${event.tid}`) ?? 'other'
    busy.set(name, (busy.get(name) ?? 0) + (event.tdur ?? event.dur ?? 0))
  }
  const share = (match: (name: string) => boolean) =>
    Math.round(([...busy].filter(([name]) => match(name)).reduce((sum, [, micros]) => sum + micros, 0) / (span * 1e6)) * 1000) / 10
  const gaps = pushes
    .map(event => event.ts)
    .toSorted((a, b) => a - b)
    .flatMap((ts, index, all) => (index === 0 ? [] : [(ts - (all[index - 1] ?? ts)) / 1000]))
    .toSorted((a, b) => a - b)
  const p95 = gaps.length === 0 ? undefined : Math.round((gaps[Math.floor(gaps.length * 0.95)] ?? 0) * 10) / 10
  globalThis.console.log(
    JSON.stringify({
      label: flag('label') ?? decoration.theme,
      ...decoration,
      profile: `${gpu ? 'gpu' : 'software'}${cpu > 1 ? ` cpu×${cpu}` : ''}`,
      viewport: `${width}x${height}@${dpr}`,
      fps: Math.round((pushes.length / span) * 10) / 10,
      seconds: Math.round(span * 10) / 10,
      medianFrameGapMs: gaps.length === 0 ? undefined : Math.round((gaps[Math.floor(gaps.length / 2)] ?? 0) * 10) / 10,
      p95FrameGapMs: p95,
      workerPct: share(name => name.startsWith('DedicatedWorker')),
      mainPct: share(name => name === 'CrRendererMain'),
      gpuPct: share(name => name.startsWith('CrGpuMain') || name.startsWith('VizCompositor')),
    }),
  )
} finally {
  await browser.close()
}
