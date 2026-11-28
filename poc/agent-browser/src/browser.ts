/* oxlint-disable effect-antislop/no-silent-error-swallow, antislop/require-safety-comment-for-type-assertion -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import { chromium, type Browser, type Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { processTable, treeRssMb } from './processes.ts'

/**
 * The plugin shape the plan asks for, prototyped on one engine: one browser per thread, opened for a URL, driven by
 * role and name rather than coordinates, summarised as an accessibility tree plus bounded console and network buffers,
 * and closed with the thread. Nothing here is product code; `plugins/browser` is built from what survives.
 */

class BrowserFailure extends Schema.TaggedError<BrowserFailure>()('BrowserFailure', {
  operation: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `browser ${this.operation}: ${this.reason}`
  }
}

export class StaleRef extends Schema.TaggedError<StaleRef>()('StaleRef', {
  ref: Schema.String,
  snapshot: Schema.Number,
  current: Schema.Number,
}) {
  override get message() {
    return `ref ${this.ref} came from snapshot ${this.snapshot} and the page has navigated since (now ${this.current}); take a new snapshot`
  }
}

const ConsoleEntry = Schema.Struct({ kind: Schema.String, text: Schema.String })
type ConsoleEntry = typeof ConsoleEntry.Type

const NetworkSummary = Schema.Struct({
  requests: Schema.Number,
  failed: Schema.Number,
  blocked: Schema.Number,
  byOrigin: Schema.Record(Schema.String, Schema.Number),
})
type NetworkSummary = typeof NetworkSummary.Type

const SnapshotRef = Schema.Struct({ ref: Schema.String, role: Schema.String, name: Schema.String })

const Snapshot = Schema.Struct({
  threadId: Schema.String,
  snapshot: Schema.Number,
  url: Schema.String,
  title: Schema.String,
  nodes: Schema.Number,
  tree: Schema.String,
  domBytes: Schema.Number,
  refs: Schema.Array(SnapshotRef),
  console: Schema.Array(ConsoleEntry),
  network: NetworkSummary,
})
type Snapshot = typeof Snapshot.Type

/** A command names a role and an accessible name, or a ref from the latest snapshot. Never a coordinate. */
export type ActCommand =
  | { readonly command: 'click'; readonly ref?: string; readonly role?: string; readonly name?: string }
  | { readonly command: 'fill'; readonly ref?: string; readonly role?: string; readonly name?: string; readonly text: string }
  | { readonly command: 'press'; readonly key: string }
  | { readonly command: 'goto'; readonly url: string }

type ActResult = { readonly command: string; readonly target: string; readonly milliseconds: number }

export interface OpenOptions {
  readonly url: string
  /** Origins the page may request. Anything else is aborted, which is an application-level guard, not a sandbox. */
  readonly allowedOrigins: ReadonlyArray<string>
}

interface ThreadBrowser {
  readonly threadId: string
  readonly pid: number
  readonly open: (options: OpenOptions) => Effect.Effect<void, BrowserFailure>
  readonly snapshot: Effect.Effect<Snapshot, BrowserFailure>
  readonly screenshot: Effect.Effect<Uint8Array, BrowserFailure>
  readonly act: (command: ActCommand) => Effect.Effect<ActResult, BrowserFailure | StaleRef>
  readonly close: Effect.Effect<void, never, FileSystem.FileSystem>
  readonly rssMb: Effect.Effect<number, never, FileSystem.FileSystem>
}

/** Buffers are bounded so a chatty page cannot grow the snapshot without limit or keep payloads for long. */
const CONSOLE_CAP = 50

interface BrowserState {
  page: Page | undefined
  console: Array<ConsoleEntry>
  network: { requests: number; failed: number; blocked: number; byOrigin: Record<string, number> }
  snapshot: number
  refs: Map<string, { role: string; name: string; snapshot: number }>
}

const attempt = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: error => new BrowserFailure({ operation, reason: String(error) }) })

/** `- button "Sign in"`: the role and accessible name Playwright's ARIA snapshot prints for one node. */
const refLine = /^\s*-\s+([\w-]+)(?:\s+"((?:[^"\\]|\\.)*)")?/u

const parseTree = (tree: string) => {
  const refs: Array<{ ref: string; role: string; name: string }> = []
  for (const line of tree.split('\n')) {
    const match = refLine.exec(line)
    if (match === null) continue
    refs.push({ ref: `e${refs.length + 1}`, role: match[1] ?? 'generic', name: (match[2] ?? '').replaceAll('\\"', '"') })
  }
  return refs
}

const originOf = (url: string) => new URL(url).origin

const openPage = (browser: Browser, state: BrowserState, options: OpenOptions) =>
  Effect.gen(function* () {
    const context = yield* attempt('newContext', () => browser.newContext({ viewport: { width: 1280, height: 800 } }))
    const allowed = new Set(options.allowedOrigins.map(originOf))
    yield* attempt('route', () =>
      context.route('**/*', route => {
        const url = route.request().url()
        if (url.startsWith('data:') || url.startsWith('blob:') || allowed.has(originOf(url))) return route.continue()
        state.network.blocked += 1
        return route.abort('blockedbyclient')
      }),
    )
    const page = yield* attempt('newPage', () => context.newPage())
    page.on('console', message => {
      state.console.push({ kind: message.type(), text: message.text().slice(0, 500) })
      if (state.console.length > CONSOLE_CAP) state.console.shift()
    })
    page.on('pageerror', error => {
      state.console.push({ kind: 'pageerror', text: String(error).slice(0, 500) })
      if (state.console.length > CONSOLE_CAP) state.console.shift()
    })
    page.on('request', request => {
      state.network.requests += 1
      const origin = originOf(request.url())
      state.network.byOrigin[origin] = (state.network.byOrigin[origin] ?? 0) + 1
    })
    page.on('requestfailed', () => {
      state.network.failed += 1
    })
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) state.snapshot += 1
    })
    state.page = page
    yield* attempt('goto', () => page.goto(options.url, { waitUntil: 'load', timeout: 30_000 }))
    yield* attempt('settle', () => page.waitForLoadState('networkidle', { timeout: 10_000 })).pipe(Effect.catch(() => Effect.void))
  })

const readSnapshot = (threadId: string, state: BrowserState) =>
  Effect.gen(function* () {
    const page = state.page
    if (page === undefined) return yield* new BrowserFailure({ operation: 'snapshot', reason: 'no page is open' })
    const tree = yield* attempt('ariaSnapshot', () => page.locator('body').ariaSnapshot())
    const html = yield* attempt('content', () => page.content())
    const title = yield* attempt('title', () => page.title())
    const parsed = parseTree(tree)
    state.refs = new Map(parsed.map(entry => [entry.ref, { role: entry.role, name: entry.name, snapshot: state.snapshot }]))
    return {
      threadId,
      snapshot: state.snapshot,
      url: page.url(),
      title,
      nodes: parsed.length,
      tree,
      domBytes: new TextEncoder().encode(html).byteLength,
      refs: parsed,
      console: [...state.console],
      network: { ...state.network, byOrigin: { ...state.network.byOrigin } },
    } satisfies Snapshot
  })

const readScreenshot = (state: BrowserState) =>
  attempt('screenshot', () => {
    const page = state.page
    if (page === undefined) throw new Error('no page is open')
    return page.screenshot({ type: 'png' })
  })

const resolveTarget = (state: BrowserState, command: { ref?: string; role?: string; name?: string }) =>
  Effect.gen(function* () {
    if (command.ref !== undefined) {
      const found = state.refs.get(command.ref)
      if (found === undefined) return yield* new BrowserFailure({ operation: 'act', reason: `no ref ${command.ref} in the latest snapshot` })
      if (found.snapshot !== state.snapshot) return yield* new StaleRef({ ref: command.ref, snapshot: found.snapshot, current: state.snapshot })
      return { role: found.role, name: found.name }
    }
    if (command.role === undefined) return yield* new BrowserFailure({ operation: 'act', reason: 'a command names a ref, or a role and a name' })
    return { role: command.role, name: command.name ?? '' }
  })

const runAct = (state: BrowserState, command: ActCommand) =>
  Effect.gen(function* () {
    const page = state.page
    if (page === undefined) return yield* new BrowserFailure({ operation: 'act', reason: 'no page is open' })
    const started = performance.now()
    if (command.command === 'press') {
      yield* attempt('press', () => page.keyboard.press(command.key))
      return { command: 'press', target: command.key, milliseconds: Math.round(performance.now() - started) }
    }
    if (command.command === 'goto') {
      yield* attempt('goto', () => page.goto(command.url, { waitUntil: 'load', timeout: 30_000 }))
      return { command: 'goto', target: command.url, milliseconds: Math.round(performance.now() - started) }
    }
    const target = yield* resolveTarget(state, command)
    const locator = page.getByRole(target.role as Parameters<Page['getByRole']>[0], { name: target.name, exact: true }).first()
    if (command.command === 'click') yield* attempt('click', () => locator.click({ timeout: 10_000 }))
    else yield* attempt('fill', () => locator.fill(command.text, { timeout: 10_000 }))
    return {
      command: command.command,
      target: `${target.role} "${target.name}"`,
      milliseconds: Math.round(performance.now() - started),
    }
  })

/** A closed browser must leave nothing behind; the spike reports one that did instead of rounding it off. */
const waitForExit = (pid: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    for (let poll = 0; poll < 60; poll += 1) {
      if (!(yield* fs.exists(`/proc/${pid}`).pipe(Effect.orElseSucceed(() => false)))) return
      yield* Effect.sleep('50 millis')
    }
  })

const closeBrowser = (browser: Browser, state: BrowserState, pid: number) =>
  Effect.gen(function* () {
    state.page = undefined
    yield* Effect.tryPromise(() => browser.close()).pipe(Effect.catch(() => Effect.void))
    yield* waitForExit(pid)
  })

const browserPidOf = (browser: Browser) =>
  Effect.gen(function* () {
    const session = yield* attempt('browserSession', () => browser.newBrowserCDPSession())
    const info = yield* attempt('processInfo', () => session.send('SystemInfo.getProcessInfo'))
    yield* Effect.tryPromise(() => session.detach()).pipe(Effect.catch(() => Effect.void))
    return info.processInfo.find(process => process.type === 'browser')?.id ?? 0
  })

/**
 * One browser per thread. The launch is scoped, so a thread that ends, a cancellation or a failed open closes the
 * process it started: `Effect.scoped` around a thread's work is the lifetime.
 */
export const openThreadBrowser = (threadId: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const browser = yield* attempt('launch', () => chromium.launch({ headless: true }))
      const pid = yield* browserPidOf(browser).pipe(Effect.catch(() => Effect.succeed(0)))
      const state: BrowserState = {
        page: undefined,
        console: [],
        network: { requests: 0, failed: 0, blocked: 0, byOrigin: {} },
        snapshot: 0,
        refs: new Map(),
      }
      const threadBrowser: ThreadBrowser = {
        threadId,
        pid,
        open: options => openPage(browser, state, options),
        get snapshot() {
          return Effect.suspend(() => readSnapshot(threadId, state))
        },
        get screenshot() {
          return Effect.suspend(() => readScreenshot(state))
        },
        get close() {
          return Effect.suspend(() => closeBrowser(browser, state, pid))
        },
        get rssMb() {
          return processTable.pipe(Effect.map(table => treeRssMb(table, pid)))
        },
        act: command => Effect.suspend(() => runAct(state, command)),
      }
      return threadBrowser
    }),
    threadBrowser => threadBrowser.close,
  )
