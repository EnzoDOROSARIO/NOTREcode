import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test'
import { Console, Duration, Effect, FileSystem, Option, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { WebTraffic } from '../../src/traffic/analyze.ts'

/**
 * `run`: one side of the web sync engine's before/after table. It builds the checkout's shipped bundle
 * (`apps/cli/build.ts --no-binaries`), seeds a fresh home with that bundle's own CLI (the same commands and scripted
 * replies on both sides), serves it with `notre serve`, signs in once through the one-use link and drives Chromium through
 * each scenario `--runs` times. `table`: the two sides' medians and spreads, raw numbers first.
 *
 * Only counts, sizes and timings are written: no header, cookie, body or login link.
 */

const usage = `usage:
  node verification/bench/web-traffic/compare.ts run --checkout <dir> --label <name> --out <dir> [--runs 3] [--idle-minutes 5] [--long 60]
  node verification/bench/web-traffic/compare.ts table <before results.json> <after results.json>`

const scenarios = ['cold', 'warm-reload', 'open-long-thread', 'switch-5-threads', 'stream-turn', 'reconnect', 'idle'] as const
const ScenarioName = Schema.Literals(scenarios)
type ScenarioName = typeof ScenarioName.Type

const Metrics = Schema.Struct({
  httpRequests: Schema.Number,
  httpKbReceived: Schema.Number,
  httpKbSent: Schema.Number,
  wsCalls: Schema.Number,
  wsMessagesSent: Schema.Number,
  wsMessagesReceived: Schema.Number,
  wsKbSent: Schema.Number,
  wsKbReceived: Schema.Number,
  visibleMs: Schema.NullOr(Schema.Number),
  windowMs: Schema.Number,
})
type Metrics = typeof Metrics.Type

const ScenarioRun = Schema.Struct({ scenario: ScenarioName, run: Schema.Number, metrics: Metrics, pageErrors: Schema.Number })
type ScenarioRun = typeof ScenarioRun.Type

const Results = Schema.Struct({
  label: Schema.String,
  commit: Schema.String,
  host: Schema.String,
  /** `uptime` at the start of the side: times on a loaded host are noisy, counts and bytes are not. */
  load: Schema.String,
  node: Schema.String,
  chromium: Schema.String,
  startedAt: Schema.String,
  seed: Schema.Struct({ longThreadSends: Schema.Number, otherThreads: Schema.Number, seedMs: Schema.Number }),
  wsExtensions: Schema.Array(Schema.String),
  runs: Schema.Array(ScenarioRun),
})
type Results = typeof Results.Type

const decodeResults = Schema.decodeUnknownEffect(Schema.fromJsonString(Results))

const settleMs = 5_000
const replyMarker = 'bench-done'
const scriptedTurns = Array.from({ length: 400 }, () => ({
  text: [...Array.from({ length: 24 }, (_, chunk) => `Chunk ${String(chunk + 1)} of a scripted benchmark reply, streamed as its own delta. `), replyMarker],
}))

const kb = (bytes: number) => Math.round(bytes / 102.4) / 10

const flagsOf = (argv: ReadonlyArray<string>) => {
  const flags = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (name?.startsWith('--') === true && value !== undefined) flags.set(name, value)
  }
  return flags
}

const runCommand = Effect.fn('compare command')(function* (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(ChildProcess.make(options.command, [...options.args], { cwd: options.cwd, env: options.env, extendEnv: false }))
  const [out, err] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], { concurrency: 2 })
  const code = yield* child.exitCode
  if (code !== 0) return yield* Effect.fail(new Error(`${options.args.slice(1, 4).join(' ')} exited ${String(code)}: ${err.slice(-600).replaceAll(/#login=\S+/gu, '#login=…')}`))

  return out
}, Effect.scoped)

const threadIdOf = (output: string) => {
  const found = /"(?:threadId|id)"\s*:\s*"([^"]+)"/u.exec(output)?.[1]
  return found === undefined ? Effect.fail(new Error(`no thread id in: ${output.slice(0, 200)}`)) : Effect.succeed(found)
}

interface Seeded {
  readonly longId: string
  readonly longLast: string
  readonly others: ReadonlyArray<{ readonly id: string; readonly last: string }>
  readonly streamId: string
  readonly seedMs: number
}

/** The same threads on both sides, written by that side's own CLI: one long thread, five short ones, one with a single exchange for the streamed turn. */
const seed = Effect.fn('compare seed')(function* (options: { readonly cli: string; readonly project: string; readonly env: Readonly<Record<string, string>>; readonly long: number }) {
  const started = performance.now()
  const notre = (args: ReadonlyArray<string>) => runCommand({ command: process.execPath, args: [options.cli, ...args], cwd: options.project, env: options.env })
  const create = (title: string) => Effect.flatMap(notre(['threads', 'new', title, '--json']), threadIdOf)
  const longId = yield* create('Bench long thread')
  for (let index = 1; index <= options.long; index++) yield* notre(['threads', 'send', longId, `Bench long question ${String(index)}`])
  const others: Array<{ readonly id: string; readonly last: string }> = []
  for (let index = 1; index <= 5; index++) {
    const id = yield* create(`Bench thread ${String(index)}`)
    for (let send = 1; send <= 2; send++) yield* notre(['threads', 'send', id, `Bench thread ${String(index)} question ${String(send)}`])
    others.push({ id, last: `Bench thread ${String(index)} question 2` })
  }
  const streamId = yield* create('Bench stream thread')
  // A thread with no message is not listed, and the scenario opens it from its row.
  yield* notre(['threads', 'send', streamId, 'Bench stream question 0'])

  return { longId, longLast: `Bench long question ${String(options.long)}`, others, streamId, seedMs: Math.round(performance.now() - started) } satisfies Seeded
})

/** `notre serve` on its own port for the scope's life, and the one-use login link it prints; the link never leaves this process. */
const serve = Effect.fn('compare serve')(function* (options: { readonly cli: string; readonly project: string; readonly env: Readonly<Record<string, string>> }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [options.cli, 'serve', '--no-hot', '--port', '0'], { cwd: options.project, env: options.env, extendEnv: false, killSignal: 'SIGTERM' }),
  )
  yield* Effect.forkScoped(Stream.runDrain(child.stderr))
  const link = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map(line => /https?:\/\/\S+#login=\S+/u.exec(line)?.[0] ?? ''),
    Stream.filter(link => link !== ''),
    Stream.runHead,
    Effect.timeout(Duration.seconds(120)),
  )
  if (Option.isNone(link)) return yield* Effect.fail(new Error('notre serve exited before its login link'))

  return new URL(link.value)
})

interface Probe {
  sockets: Array<WebSocket>
}

declare global {
  var __compare: Probe | undefined
}

/** Runs before the page's scripts: keeps the page's sockets so the reconnect scenario can drop them. */
const socketProbe = () => {
  const probe: Probe = { sockets: [] }
  globalThis.__compare = probe
  // oxlint-disable-next-line antislop/no-passthrough-variable -- the page's own socket class, taken before the wrapper replaces it.
  const Native = WebSocket
  globalThis.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | Array<string>) {
      super(url, protocols)
      probe.sockets.push(this)
    }
  }
}

/** Counts what one page sends and receives, from DevTools: HTTP on the wire (`encodedDataLength`), WebSocket frames as payload bytes. */
const collector = async (page: Page, extensions: Set<string>) => {
  const cdp: CDPSession = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  const zero = () => ({ httpRequests: 0, httpBytesReceived: 0, httpBytesSent: 0, wsCalls: 0, wsSent: 0, wsReceived: 0, wsBytesSent: 0, wsBytesReceived: 0, errors: 0 })
  let counts = zero()
  page.on('pageerror', () => {
    counts.errors += 1
  })
  cdp.on('Network.requestWillBeSent', event => {
    if (event.request.url.startsWith('data:')) return
    counts.httpRequests += 1
    counts.httpBytesSent += event.request.url.length + JSON.stringify(event.request.headers).length + (event.request.postData?.length ?? 0)
  })
  cdp.on('Network.loadingFinished', event => {
    counts.httpBytesReceived += event.encodedDataLength
  })
  cdp.on('Network.webSocketHandshakeResponseReceived', event => {
    extensions.add(Object.entries(event.response.headers).find(([name]) => name.toLowerCase() === 'sec-websocket-extensions')?.[1] ?? 'none')
  })
  const frame = (direction: 'sent' | 'received') => (event: { readonly response: { readonly opcode: number; readonly payloadData: string } }) => {
    const classified = WebTraffic.classifyFrame({ atMs: 0, direction, opcode: event.response.opcode, payload: event.response.payloadData, page: 0 })
    if (direction === 'received') {
      counts.wsReceived += 1
      counts.wsBytesReceived += classified.bytes
      return
    }
    counts.wsSent += 1
    counts.wsBytesSent += classified.bytes
    if (classified.tag === 'Invoke' || classified.tag === 'Stream') counts.wsCalls += 1
  }
  cdp.on('Network.webSocketFrameSent', frame('sent'))
  cdp.on('Network.webSocketFrameReceived', frame('received'))
  let since = performance.now()
  return {
    reset: () => {
      counts = zero()
      since = performance.now()
    },
    take: (visibleMs: number | null) => ({
      metrics: {
        httpRequests: counts.httpRequests,
        httpKbReceived: kb(counts.httpBytesReceived),
        httpKbSent: kb(counts.httpBytesSent),
        wsCalls: counts.wsCalls,
        wsMessagesSent: counts.wsSent,
        wsMessagesReceived: counts.wsReceived,
        wsKbSent: kb(counts.wsBytesSent),
        wsKbReceived: kb(counts.wsBytesReceived),
        visibleMs: visibleMs === null ? null : Math.round(visibleMs),
        windowMs: Math.round(performance.now() - since),
      } satisfies Metrics,
      pageErrors: counts.errors,
    }),
  }
}

const connected = async (page: Page) => {
  await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 60_000 })
  await page.locator('[data-plugins="loaded"]').waitFor({ state: 'attached', timeout: 60_000 })
}

const firstRow = (page: Page) => page.locator('#threads li[data-thread]').first().waitFor({ state: 'visible', timeout: 60_000 })

const panelText = (page: Page, threadId: string, text: string) =>
  page.locator(`[data-thread-panel="${threadId}"]`).getByText(text, { exact: false }).last().waitFor({ state: 'visible', timeout: 60_000 })

const openRow = (page: Page, threadId: string) =>
  page.locator(`#threads li[data-thread="${threadId}"]`).first().click({ position: { x: 30, y: 10 }, timeout: 15_000 })

const timed = async (action: () => Promise<void>) => {
  const started = performance.now()
  await action()
  return performance.now() - started
}

/** Runs in the page, so it carries everything it uses: the leaf elements under `selector` whose text holds `marker`. */
const repliesIn = (options: { readonly selector: string; readonly marker: string }) =>
  [...document.querySelectorAll(options.selector)].filter(node => node.children.length === 0 && node.textContent?.includes(options.marker) === true).length

/** Runs in the page: whether more replies than `count` are drawn. */
const moreRepliesThan = (options: { readonly selector: string; readonly marker: string; readonly count: number }) =>
  [...document.querySelectorAll(options.selector)].filter(node => node.children.length === 0 && node.textContent?.includes(options.marker) === true).length > options.count

/** One pass over every scenario: one tab walks the visible ones in order, a second tab, list only, sits idle. */
const sideRun = async (options: {
  readonly browser: Browser
  readonly origin: string
  readonly storage: Awaited<ReturnType<BrowserContext['storageState']>>
  readonly seeded: Seeded
  readonly run: number
  readonly label: string
  readonly idleMs: number
  readonly extensions: Set<string>
}): Promise<ReadonlyArray<ScenarioRun>> => {
  const results: Array<ScenarioRun> = []
  const record = (scenario: ScenarioName, taken: { readonly metrics: Metrics; readonly pageErrors: number }) => {
    results.push({ scenario, run: options.run, ...taken })
    console.error(`${options.label} run ${String(options.run + 1)} ${scenario}: ${JSON.stringify(taken.metrics)}`)
  }
  const newPage = async () => {
    const context = await options.browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: options.storage })
    await context.addInitScript(socketProbe)
    const page = await context.newPage()
    return { context, page, counts: await collector(page, options.extensions) }
  }
  const streamPanel = `[data-thread-panel="${options.seeded.streamId}"]`

  const session = await newPage()
  try {
    const page = session.page
    const visibleCold = await timed(async () => {
      await page.goto(`${options.origin}/`, { waitUntil: 'commit', timeout: 60_000 })
      await firstRow(page)
    })
    await connected(page)
    await page.waitForTimeout(settleMs)
    record('cold', session.counts.take(visibleCold))

    session.counts.reset()
    const visibleWarm = await timed(async () => {
      await page.reload({ waitUntil: 'commit', timeout: 60_000 })
      await firstRow(page)
    })
    await connected(page)
    await page.waitForTimeout(settleMs)
    record('warm-reload', session.counts.take(visibleWarm))

    session.counts.reset()
    const visibleLong = await timed(async () => {
      await openRow(page, options.seeded.longId)
      await panelText(page, options.seeded.longId, options.seeded.longLast)
    })
    await page.waitForTimeout(settleMs)
    record('open-long-thread', session.counts.take(visibleLong))

    session.counts.reset()
    const visibleSwitch = await timed(async () => {
      for (const thread of options.seeded.others) {
        await openRow(page, thread.id)
        await panelText(page, thread.id, thread.last)
      }
    })
    await page.waitForTimeout(settleMs)
    record('switch-5-threads', session.counts.take(visibleSwitch))

    await openRow(page, options.seeded.streamId)
    await page.locator(streamPanel).first().waitFor({ state: 'visible', timeout: 30_000 })
    await page.waitForTimeout(settleMs)
    const before = await page.evaluate(repliesIn, { selector: `${streamPanel} *`, marker: replyMarker })
    const composer = page.getByRole('combobox', { name: 'Message' })
    await composer.fill(`Bench stream ${options.label} run ${String(options.run + 1)}`)
    session.counts.reset()
    const visibleStream = await timed(async () => {
      await composer.press('Enter')
      await page.waitForFunction(moreRepliesThan, { selector: `${streamPanel} *`, marker: replyMarker, count: before }, { timeout: 60_000 })
    })
    await page.waitForTimeout(settleMs)
    record('stream-turn', session.counts.take(visibleStream))

    session.counts.reset()
    const visibleReconnect = await timed(async () => {
      await page.evaluate(() => {
        for (const socket of globalThis.__compare?.sockets ?? []) socket.close()
      })
      await page.locator('#connection:not([data-status="connected"])').waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined)
      await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 60_000 })
    })
    await page.waitForTimeout(settleMs)
    record('reconnect', session.counts.take(visibleReconnect))
  } finally {
    await session.context.close()
  }

  const idle = await newPage()
  try {
    await idle.page.goto(`${options.origin}/`, { waitUntil: 'commit', timeout: 60_000 })
    await firstRow(idle.page)
    await connected(idle.page)
    await idle.page.waitForTimeout(10_000)
    idle.counts.reset()
    await idle.page.waitForTimeout(options.idleMs)
    record('idle', idle.counts.take(null))
  } finally {
    await idle.context.close()
  }
  return results
}

const runSide = Effect.fn('compare run')(function* (flags: Map<string, string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const checkoutFlag = flags.get('--checkout')
  const label = flags.get('--label')
  const outFlag = flags.get('--out')
  if (checkoutFlag === undefined || label === undefined || outFlag === undefined) return yield* Effect.fail(new Error(usage))
  const checkout = path.resolve(checkoutFlag)
  const out = path.resolve(outFlag)
  const runs = Number(flags.get('--runs') ?? 3)
  const idleMs = Number(flags.get('--idle-minutes') ?? 5) * 60_000
  const long = Number(flags.get('--long') ?? 60)
  const build = path.join(out, 'build')
  const home = path.join(out, 'home')
  const project = path.join(out, 'project')
  const cli = path.join(build, 'notre.mjs')
  const hostEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? out }
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  if (!(yield* fs.exists(cli))) yield* runCommand({ command: process.execPath, args: [path.join(checkout, 'apps', 'cli', 'build.ts'), '--out-dir', build, '--no-binaries'], cwd: checkout, env: hostEnv })
  const turns = path.join(out, 'turns.json')
  yield* fs.writeFileString(turns, JSON.stringify(scriptedTurns))
  const env = { PATH: hostEnv.PATH, LANG: 'C.UTF-8', HOME: home, NOTRECODE_HOME: home, NOTRECODE_SCRIPTED_MODEL: turns, NOTRECODE_TEST_OWNER_PID: String(process.pid) }
  const commit = (yield* runCommand({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: checkout, env: hostEnv })).trim()
  const host = (yield* runCommand({ command: 'hostname', args: [], cwd: out, env: hostEnv })).trim()
  const load = (yield* runCommand({ command: 'uptime', args: [], cwd: out, env: hostEnv })).trim()
  const seeded = yield* seed({ cli, project, env, long })
  yield* Console.error(`${label}: seeded in ${String(seeded.seedMs)} ms`)
  const link = yield* serve({ cli, project, env })
  const browser = yield* Effect.acquireRelease(
    Effect.promise(() => chromium.launch({ headless: true })),
    opened => Effect.promise(() => opened.close()),
  )
  const extensions = new Set<string>()
  const runsDone = yield* Effect.tryPromise(async () => {
    const login = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const loginPage = await login.newPage()
    await loginPage.goto(link.href, { timeout: 60_000 })
    await loginPage.getByRole('combobox', { name: 'Message' }).waitFor({ state: 'visible', timeout: 60_000 })
    const storage = await login.storageState()
    await login.close()
    const all: Array<ScenarioRun> = []
    for (let index = 0; index < runs; index++) all.push(...(await sideRun({ browser, origin: link.origin, storage, seeded, run: index, label, idleMs, extensions })))
    return all
  })
  const results: Results = {
    label,
    commit,
    host,
    load,
    node: process.version,
    chromium: browser.version(),
    startedAt: new Date().toISOString(),
    seed: { longThreadSends: long, otherThreads: seeded.others.length, seedMs: seeded.seedMs },
    wsExtensions: [...extensions],
    runs: runsDone,
  }
  const file = path.join(out, 'results.json')
  yield* fs.writeFileString(file, `${JSON.stringify(results, null, 2)}\n`)
  yield* Console.log(file)
}, Effect.scoped)

const metricNames: ReadonlyArray<{ readonly key: keyof Metrics; readonly label: string }> = [
  { key: 'wsCalls', label: 'RPC calls' },
  { key: 'httpRequests', label: 'HTTP requests' },
  { key: 'httpKbReceived', label: 'HTTP kB received (wire)' },
  { key: 'httpKbSent', label: 'HTTP kB sent' },
  { key: 'wsMessagesReceived', label: 'WS messages received' },
  { key: 'wsMessagesSent', label: 'WS messages sent' },
  { key: 'wsKbReceived', label: 'WS kB received' },
  { key: 'wsKbSent', label: 'WS kB sent' },
  { key: 'visibleMs', label: 'visible (ms)' },
]

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

const rounded = (value: number) => String(Math.round(value * 10) / 10)

const cell = (values: ReadonlyArray<number>) => (values.length === 0 ? '—' : `${rounded(median(values))} (${rounded(Math.min(...values))}–${rounded(Math.max(...values))})`)

const valuesOf = (results: Results, scenario: ScenarioName, key: keyof Metrics) =>
  results.runs.flatMap(entry => {
    const value = entry.scenario === scenario ? entry.metrics[key] : null
    return value === null ? [] : [value]
  })

const table = Effect.fn('compare table')(function* (files: { readonly before: string; readonly after: string }) {
  const fs = yield* FileSystem.FileSystem
  const before = yield* decodeResults(yield* fs.readFileString(files.before))
  const after = yield* decodeResults(yield* fs.readFileString(files.after))
  const lines = [
    `before \`${before.commit.slice(0, 12)}\` on ${before.host}, after \`${after.commit.slice(0, 12)}\` on ${after.host}; ${String(before.runs.length / scenarios.length)} / ${String(after.runs.length / scenarios.length)} runs; median (min–max).`,
    `load: before ${before.load}; after ${after.load}`,
    `WebSocket extensions: before ${before.wsExtensions.join(', ')}, after ${after.wsExtensions.join(', ')} (WS kB are frame payload bytes).`,
    '',
    '| scenario | metric | before | after | change |',
    '| --- | --- | --- | --- | --- |',
  ]
  for (const scenario of scenarios)
    for (const metric of metricNames) {
      const was = valuesOf(before, scenario, metric.key)
      const now = valuesOf(after, scenario, metric.key)
      if (was.length === 0 && now.length === 0) continue
      const delta = median(now) - median(was)
      const sign = delta > 0 ? '+' : ''
      const percent = median(was) === 0 ? '' : ` (${sign}${String(Math.round((delta / median(was)) * 100))} %)`
      lines.push(`| ${scenario} | ${metric.label} | ${cell(was)} | ${cell(now)} | ${sign}${rounded(delta)}${percent} |`)
    }
  yield* Console.log(lines.join('\n'))
})

const program = Effect.gen(function* () {
  const [command, ...rest] = yield* (yield* Stdio.Stdio).args
  if (command === 'run') return yield* runSide(flagsOf(rest))
  const [before, after] = rest
  if (command === 'table' && before !== undefined && after !== undefined) return yield* table({ before, after })
  yield* Console.error(usage)
  process.exitCode = 2
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
