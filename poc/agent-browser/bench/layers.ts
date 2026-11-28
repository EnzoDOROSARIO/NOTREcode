/* oxlint-disable antislop/no-unsafe-dictionary-type, antislop/require-safety-comment-for-type-assertion, antislop/no-passthrough-variable, antislop/no-export-bag -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import { chromium, type Browser as PlaywrightBrowser, type Page } from '@playwright/test'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Ref, Scope, Stream } from 'effect'
import { startMcp, type McpClient } from './mcp.ts'

/**
 * Four ways to give a model a browser, behind one interface that counts what the model pays: every call is a step, every
 * character a tool hands back is a byte the model reads. The engine underneath is the same Chromium for all four, so the
 * difference the table shows is the agent layer, not the renderer.
 *
 * The interface is deliberately the shape the prototype needs and no more: navigate, take a snapshot, act on an element
 * by the identity that layer issues, press a key, and answer what the page currently says.
 */

export class LayerFailure extends Error {
  override readonly name = 'LayerFailure'
}

interface Step {
  readonly action: string
  readonly bytes: number
  readonly ms: number
  readonly note: string
}

/** Everything a task needs, plus the ledger of what it cost. */
/** What any layer may need: the runner provides these at the boundary, so the layer types stay about the layer. */
export type LayerServices = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Scope.Scope

export interface Layer {
  readonly name: string
  readonly model: string
  readonly actionModel: string
  readonly setupSteps: ReadonlyArray<string>
  readonly open: (url: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly snapshot: Effect.Effect<string, LayerFailure, LayerServices>
  readonly clickName: (role: string, name: RegExp) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly clickRef: (ref: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly fillName: (role: string, name: RegExp, text: string) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly fillRef: (ref: string, text: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly press: (key: string) => Effect.Effect<void, LayerFailure, LayerServices>
  /** The identity the last snapshot issued for the element whose accessible name matches, or a failure saying why not. */
  readonly refFor: (name: RegExp) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly steps: Effect.Effect<ReadonlyArray<Step>>
  readonly resetSteps: Effect.Effect<void>
}

const text = (value: string) => new TextEncoder().encode(value).byteLength

const makeLayer = (options: {
  readonly name: string
  readonly model: string
  readonly actionModel: string
  readonly setupSteps: ReadonlyArray<string>
  readonly open: (url: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly snapshot: Effect.Effect<string, LayerFailure, LayerServices>
  readonly clickName: (role: string, name: RegExp) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly clickRef: (ref: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly fillName: (role: string, name: RegExp, text: string) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly fillRef: (ref: string, text: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly press: (key: string) => Effect.Effect<void, LayerFailure, LayerServices>
  readonly refFor: (name: RegExp) => Effect.Effect<string, LayerFailure, LayerServices>
  readonly steps: Effect.Effect<ReadonlyArray<Step>>
  readonly resetSteps: Effect.Effect<void>
}): Layer => options

/** Records one call: its label, the bytes the layer handed the model, and how long it took. */
const ledger = () =>
  Effect.gen(function* () {
    const entries = yield* Ref.make<Array<Step>>([])
    const step = <A, E, R>(action: string, note: string, effect: Effect.Effect<A, E, R>, bytes: (value: A) => number = () => 0) =>
      Effect.gen(function* () {
        const started = performance.now()
        const value = yield* effect
        const ms = Math.round(performance.now() - started)
        yield* Ref.update(entries, all => [...all, { action, bytes: bytes(value), ms, note }])
        return value
      })
    return {
      step,
      steps: Ref.get(entries).pipe(Effect.map(all => [...all])),
      resetSteps: Ref.set(entries, []),
      record: (entry: Step) => Ref.update(entries, all => [...all, entry]),
    }
  })

/** Waits for the app to say it is connected, so every engine starts its tasks on a rendered page. */
const settle = (page: Page) =>
  Effect.tryPromise({
    try: async () => {
      await page.getByText('connected', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 })
      await page.waitForTimeout(400)
    },
    catch: error => new LayerFailure(`the page never reported connected: ${String(error).slice(0, 200)}`),
  })

const attempt = <A>(label: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: error => new LayerFailure(`${label}: ${String(error).split('\n')[0]?.slice(0, 300)}`) })

const missing = (name: RegExp) => new LayerFailure(`no element in the snapshot matched ${name}`)

/**
 * Extracts `[ref=e12]` / `uid=1_12` from the snapshot line whose accessible name matches. Playwright MCP quotes a name
 * that is an `aria-label` and nests a name it reads from text as a child node, so a candidate line is matched together
 * with the line under it: the name is either quoted on the line or the text after its colon.
 */
const refFrom = (pattern: RegExp) => (snapshot: string, name: RegExp) => {
  const lines = snapshot.split('\n')
  const roles = /\b(button|tab|switch|link|checkbox|textbox|combobox|menuitem|option|treeitem|radio|slider)\b/u
  const matches = (value: string) => value.length > 0 && name.test(value)
  const ownText = (line: string) => (/:([^:]*)$/u.exec(line)?.[1] ?? '').trim()
  const candidates = lines.flatMap((line, index) => {
    if (!pattern.test(line)) return []
    const context = lines.slice(index, index + 5).join('\n')
    const quoted = [...context.matchAll(/"([^"]*)"/gu)].map(match => match[1] ?? '')
    const trailing = [...context.matchAll(/:\s*([^"[][^:]*)$/gmu)].map(match => (match[1] ?? '').trim())
    return [...quoted, ...trailing].some(matches) ? [line] : []
  })
  /** Names quoted on the line win; a text-only name is the fallback. */
  const fromText = (() => {
    if (candidates.length > 0) return undefined
    const at = lines.findIndex(line => matches(ownText(line)) && !pattern.test(line))
    if (at < 0) return undefined
    for (let index = at; index >= Math.max(0, at - 12); index -= 1) {
      const candidate = lines[index]
      if (candidate !== undefined && pattern.test(candidate) && roles.test(candidate)) return candidate
    }
    return undefined
  })()
  if (fromText !== undefined) return pattern.exec(fromText)?.[1]
  const control = candidates.filter(line => roles.test(line))
  const line = (control.length > 0 ? control : candidates).at(-1)
  if (line === undefined) return undefined
  return pattern.exec(line)?.[1]
}

export const makePlaywrightLayer = (options: { readonly headless?: boolean }) =>
  Effect.gen(function* () {
    const ledgerState = yield* ledger()
    let browser: PlaywrightBrowser | undefined
    let page: Page | undefined
    const current = () => {
      if (page === undefined) throw new LayerFailure('no page is open')
      return page
    }
    const layer: Layer = makeLayer({
      name: 'playwright',
      model: 'accessibility tree (aria snapshot), no refs',
      actionModel: 'role + accessible name (getByRole), or a CSS selector',
      setupSteps: ['launch', 'login'],
      open: url =>
        Effect.gen(function* () {
          if (browser === undefined) {
            browser = yield* attempt('launch', () => chromium.launch({ headless: options.headless ?? true }))
          }
          const opened = yield* attempt('goto', () =>
            browser === undefined ? Promise.reject(new Error('no browser')) : browser.newPage({ viewport: { width: 1280, height: 900 } }),
          )
          page = opened
          yield* attempt('goto', () => opened.goto(url, { waitUntil: 'domcontentloaded' }))
          yield* settle(opened)
        }).pipe(Effect.mapError(error => (error instanceof LayerFailure ? error : new LayerFailure(String(error))))),
      snapshot: Effect.gen(function* () {
        const value = yield* attempt('aria snapshot', () => current().locator('body').ariaSnapshot())
        return value
      }).pipe(Effect.flatMap(value => ledgerState.step('snapshot', 'locator("body").ariaSnapshot()', Effect.succeed(value), text))),
      clickName: (role, name) =>
        ledgerState.step(
          'click',
          `getByRole("${role}", {name: ${name.source}})`,
          Effect.gen(function* () {
            const target = current()
              .getByRole(role as 'button', { name })
              .first()
            const found = yield* attempt('count', () => target.count())
            if (found === 0) return yield* Effect.fail(new LayerFailure(`no ${role} named ${name.source} on the page`))
            yield* attempt('click', () => target.click({ timeout: 15_000 })).pipe(
              Effect.catch(() => attempt('click (no stability wait)', () => target.click({ timeout: 15_000, force: true }))),
            )
            return name.source
          }),
        ),
      clickRef: () => Effect.fail(new LayerFailure('playwright issues no refs: there is nothing to click by ref')),
      fillName: (role, name, value) =>
        ledgerState.step(
          'fill',
          `getByRole("${role}", {name: ${name.source}}).fill()`,
          Effect.gen(function* () {
            yield* attempt('fill', () =>
              current()
                .getByRole(role as 'textbox', { name })
                .first()
                .fill(value, { timeout: 10_000 }),
            )
            return value
          }),
        ),
      fillRef: () => Effect.fail(new LayerFailure('playwright issues no refs: there is nothing to fill by ref')),
      press: key => ledgerState.step('press', key, attempt('press', () => current().keyboard.press(key)).pipe(Effect.map(() => undefined))),
      refFor: () => Effect.fail(new LayerFailure('playwright issues no refs')),
      steps: ledgerState.steps,
      resetSteps: ledgerState.resetSteps,
    })
    return {
      layer,
      close: Effect.gen(function* () {
        const open = browser
        browser = undefined
        page = undefined
        if (open !== undefined) yield* attempt('close', () => open.close()).pipe(Effect.ignore)
      }),
    }
  })

/** The vercel-labs CLI: one process per command against its daemon and its own Chromium build. */
export const makeAgentBrowserLayer = (options: { readonly binary: string }) =>
  Effect.gen(function* () {
    const ledgerState = yield* ledger()
    let lastSnapshot = ''
    const run = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const child = yield* spawner.spawn(
          ChildProcess.make(options.binary, [...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', forceKillAfter: '5 seconds' }),
        )
        const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
          concurrency: 'unbounded',
        })
        const code = yield* child.exitCode.pipe(Effect.timeout('60 seconds'))
        if (code !== 0)
          return yield* Effect.fail(new LayerFailure(`agent-browser ${args.join(' ')}: ${(stderr || stdout).trim().split('\n')[0]?.slice(0, 300)}`))
        return stdout
      }).pipe(
        Effect.catch(error =>
          error instanceof LayerFailure ? Effect.fail(error) : Effect.fail(new LayerFailure(`agent-browser ${args.join(' ')}: ${String(error).slice(0, 200)}`)),
        ),
      )
    const takeSnapshot = () =>
      ledgerState.step(
        'snapshot',
        'agent-browser snapshot',
        run(['snapshot']).pipe(
          Effect.tap(value =>
            Effect.sync(() => {
              lastSnapshot = value
            }),
          ),
        ),
        text,
      )
    const refOf = (name: RegExp) => {
      const found = refFrom(/@?(e\d+)/u)(lastSnapshot, name)
      return found === undefined ? Effect.fail(missing(name)) : Effect.succeed(found)
    }
    const layer: Layer = makeLayer({
      name: 'agent-browser',
      model: 'accessibility tree with refs (@e12), text only',
      actionModel: 'ref from the last snapshot (@e12), re-resolved by role + name when the element was replaced',
      setupSteps: ['open (spawns daemon + its own Chromium)', 'login: form, not the #login= hash'],
      open: url =>
        Effect.gen(function* () {
          yield* run(['open', url])
          const waited = yield* Effect.exit(run(['wait', '--text', 'connected']))
          if (waited._tag === 'Success') return
          /**
           * Its `open` does not carry the `#login=` fragment into the app, so the one-use code is pasted into the form the
           * login page offers: the same thing a person does, three commands instead of one.
           */
          const code = /#login=(\S+)$/u.exec(url)?.[1]
          if (code === undefined) return yield* Effect.fail(new LayerFailure('agent-browser never reached the app and the link carries no code'))
          const login = yield* run(['snapshot'])
          const fields = login.split('\n')
          const refOfName = (needle: string) => {
            const line = fields.find(candidate => candidate.includes(needle))
            return line === undefined ? undefined : /e\d+/u.exec(line)?.[0]
          }
          const box = refOfName('Login link or code')
          const submit = refOfName('button "Sign in"')
          if (box === undefined || submit === undefined) return yield* Effect.fail(new LayerFailure('the login page has no code field'))
          yield* run(['fill', `@${box}`, '--', code])
          yield* run(['click', `@${submit}`])
          yield* run(['wait', '--text', 'connected'])
        }).pipe(Effect.mapError(error => (error instanceof LayerFailure ? error : new LayerFailure(String(error))))),
      snapshot: Effect.suspend(() => takeSnapshot()),
      clickName: (role, name) =>
        ledgerState.step(
          'click',
          `click @ref for ${role} ${name.source}`,
          Effect.gen(function* () {
            const ref = yield* refOf(name)
            const label = yield* run(['click', `@${ref}`]).pipe(Effect.map(() => `@${ref}`))
            return label
          }),
        ),
      clickRef: ref => ledgerState.step('click', `click @${ref}`, run(['click', `@${ref}`]).pipe(Effect.map(() => undefined))),
      fillName: (role, name, value) =>
        ledgerState.step(
          'fill',
          `fill @ref for ${role} ${name.source}`,
          Effect.gen(function* () {
            const ref = yield* refOf(name)
            yield* run(['fill', `@${ref}`, '--', value])
            return value
          }),
        ),
      fillRef: (ref, value) => ledgerState.step('fill', `fill @${ref}`, run(['fill', `@${ref}`, '--', value]).pipe(Effect.map(() => undefined))),
      press: key => ledgerState.step('press', key, run(['press', key]).pipe(Effect.map(() => undefined))),
      refFor: refOf,
      steps: ledgerState.steps,
      resetSteps: ledgerState.resetSteps,
    })
    return {
      layer,
      close: run(['close', '--all']).pipe(Effect.ignore),
    }
  })

/** Playwright MCP: the same Playwright driven over MCP, whose snapshot is a YAML aria tree with `[ref=e12]`. */
export const makePlaywrightMcpLayer = (options: { readonly cli: string; readonly chrome: string }) =>
  Effect.gen(function* () {
    const ledgerState = yield* ledger()
    let server: McpClient | undefined
    let lastSnapshot = ''
    const call = (tool: string, args: Record<string, unknown>) => {
      const active = server
      if (active === undefined) return Effect.fail(new LayerFailure('the MCP server is not running'))
      return active.call(tool, args).pipe(
        Effect.mapError(error => new LayerFailure(error.message)),
        Effect.flatMap(result => (result.isError ? Effect.fail(new LayerFailure(`${tool}: ${result.text.slice(0, 300)}`)) : Effect.succeed(result))),
      )
    }
    const takeSnapshot = () =>
      ledgerState.step(
        'snapshot',
        'browser_snapshot',
        call('browser_snapshot', {}).pipe(
          Effect.map(result => result.text),
          Effect.tap(value =>
            Effect.sync(() => {
              lastSnapshot = value
            }),
          ),
        ),
        text,
      )
    const refOf = (name: RegExp) => {
      const found = refFrom(/\[ref=(e\d+)\]/u)(lastSnapshot, name)
      return found === undefined ? Effect.fail(missing(name)) : Effect.succeed(found)
    }
    const layer: Layer = makeLayer({
      name: 'playwright-mcp',
      model: 'YAML accessibility tree with refs ([ref=e12])',
      actionModel: 'ref from browser_snapshot; browser_find can search the tree by text',
      setupSteps: ['spawn MCP server', 'browser_navigate to the login link'],
      open: url =>
        Effect.gen(function* () {
          if (server === undefined) {
            const started = yield* startMcp({
              name: 'playwright-mcp',
              command: 'node',
              args: [options.cli, '--headless', '--isolated', '--executable-path', options.chrome],
            }).pipe(Effect.mapError(error => new LayerFailure(error.message)))
            server = started
          }
          yield* call('browser_navigate', { url }).pipe(Effect.map(() => undefined))
          yield* Effect.sleep('1500 millis')
        }),
      snapshot: Effect.suspend(() => takeSnapshot()),
      clickName: (role, name) =>
        ledgerState.step(
          'click',
          `browser_click ref for ${role} ${name.source}`,
          Effect.gen(function* () {
            const ref = yield* refOf(name)
            const element = name.source
            yield* call('browser_click', { element, target: ref }).pipe(Effect.map(() => undefined))
            return ref
          }),
        ),
      clickRef: ref => ledgerState.step('click', `browser_click ${ref}`, call('browser_click', { target: ref }).pipe(Effect.map(() => undefined))),
      fillName: (role, name, value) =>
        ledgerState.step(
          'fill',
          `browser_type ref for ${role} ${name.source}`,
          Effect.gen(function* () {
            const ref = yield* refOf(name)
            yield* call('browser_type', { element: name.source, target: ref, text: value }).pipe(Effect.map(() => undefined))
            return value
          }),
        ),
      fillRef: (ref, value) =>
        ledgerState.step('fill', `browser_type ${ref}`, call('browser_type', { target: ref, text: value }).pipe(Effect.map(() => undefined))),
      press: key => ledgerState.step('press', key, call('browser_press_key', { key }).pipe(Effect.map(() => undefined))),
      refFor: refOf,
      steps: ledgerState.steps,
      resetSteps: ledgerState.resetSteps,
    })
    return {
      layer,
      close: Effect.gen(function* () {
        const closed = server
        server = undefined
        if (closed === undefined) return
        yield* closed.call('browser_close', {}).pipe(Effect.ignore)
        yield* closed.child.kill({ killSignal: 'SIGTERM' })
        yield* closed.child.exitCode.pipe(Effect.timeout('10 seconds'), Effect.ignore)
      }),
    }
  })

/** Chrome DevTools MCP: uids from take_snapshot, a flat text tree built on the DevTools protocol. */
export const makeChromeDevtoolsLayer = (options: { readonly cli: string; readonly chrome: string }) =>
  Effect.gen(function* () {
    const ledgerState = yield* ledger()
    let server: McpClient | undefined
    let lastSnapshot = ''
    const call = (tool: string, args: Record<string, unknown>) => {
      const active = server
      if (active === undefined) return Effect.fail(new LayerFailure('the MCP server is not running'))
      return active.call(tool, args).pipe(
        Effect.mapError(error => new LayerFailure(error.message)),
        Effect.flatMap(result => (result.isError ? Effect.fail(new LayerFailure(`${tool}: ${result.text.slice(0, 300)}`)) : Effect.succeed(result))),
      )
    }
    const takeSnapshot = () =>
      ledgerState.step(
        'snapshot',
        'take_snapshot',
        call('take_snapshot', {}).pipe(
          Effect.map(result => result.text),
          Effect.tap(value =>
            Effect.sync(() => {
              lastSnapshot = value
            }),
          ),
        ),
        text,
      )
    const uidOf = (name: RegExp) => {
      const found = refFrom(/uid=(\S+)/u)(lastSnapshot, name)
      return found === undefined ? Effect.fail(missing(name)) : Effect.succeed(found)
    }
    const layer: Layer = makeLayer({
      name: 'chrome-devtools-mcp',
      model: 'flat text ARIA tree, uids (uid=1_12), not a YAML/aria snapshot',
      actionModel: 'uid from take_snapshot; no role+name lookup',
      setupSteps: ['spawn MCP server', 'navigate_page to the login link'],
      open: url =>
        Effect.gen(function* () {
          if (server === undefined) {
            const started = yield* startMcp({
              name: 'chrome-devtools-mcp',
              command: 'node',
              args: [options.cli, '--headless', '--isolated', '--no-page-id-routing', '--executablePath', options.chrome],
            }).pipe(Effect.mapError(error => new LayerFailure(error.message)))
            server = started
          }
          yield* call('navigate_page', { url }).pipe(Effect.map(() => undefined))
          yield* Effect.sleep('1500 millis')
        }),
      snapshot: Effect.suspend(() => takeSnapshot()),
      clickName: (role, name) =>
        ledgerState.step(
          'click',
          `click uid for ${role} ${name.source}`,
          Effect.gen(function* () {
            const uid = yield* uidOf(name)
            yield* call('click', { uid }).pipe(Effect.map(() => undefined))
            return uid
          }),
        ),
      clickRef: uid => ledgerState.step('click', `click ${uid}`, call('click', { uid }).pipe(Effect.map(() => undefined))),
      fillName: (role, name, value) =>
        ledgerState.step(
          'fill',
          `fill uid for ${role} ${name.source}`,
          Effect.gen(function* () {
            const uid = yield* uidOf(name)
            yield* call('fill', { uid, value }).pipe(Effect.map(() => undefined))
            return value
          }),
        ),
      fillRef: (uid, value) => ledgerState.step('fill', `fill ${uid}`, call('fill', { uid, value }).pipe(Effect.map(() => undefined))),
      press: key => ledgerState.step('press', key, call('press_key', { key }).pipe(Effect.map(() => undefined))),
      refFor: uidOf,
      steps: ledgerState.steps,
      resetSteps: ledgerState.resetSteps,
    })
    return {
      layer,
      close: Effect.gen(function* () {
        const closed = server
        server = undefined
        if (closed === undefined) return
        yield* closed.child.kill({ killSignal: 'SIGTERM' })
        yield* closed.child.exitCode.pipe(Effect.timeout('10 seconds'), Effect.ignore)
      }),
    }
  })
