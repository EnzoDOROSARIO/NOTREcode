import { assert, describe, it } from '@effect/vitest'
import { chromium, type Browser, type Page } from '@playwright/test'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { platform } from './dev-session.ts'
import { writeScreenshotReported } from './screenshot-write.ts'

/**
 * The "Running elsewhere" panel on the real served route (VISION 7.18): a built CLI bundle serving a scratch home, the
 * owner signing in from a `web.login` link, and the panel opened from the palette.
 *
 * VISION 7.18 keeps "nothing runs here" meaning exactly here: an answer that covered this installation alone says so,
 * and the one check that asks the peers is a person's click, never a timer. This proof is that shape on the served UI —
 * the first read is the local query (`runs: null`, so no peer was asked), its empty state asks for the check instead of
 * claiming an idle fleet, and one click dispatches `{ probe: true }` on the wire. This server is the owner's own
 * installation, so its check does run: the answer carries `runs` (empty here, as it holds no share to ask), the "not
 * asked" notice goes as soon as a check has answered, and the panel reports what the check found instead of reading its
 * own silence as an idle fleet.
 *
 * `MAOCODE_SCREENSHOTS=1` writes `plugins/runs/artifacts/elsewhere-{desktop,phone}.png`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const cliBuild = `${import.meta.dirname}/../../cli/build.ts`

const spawn = (options: { readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, options.args, {
        cwd: options.cwd,
        env: { ...options.env },
        extendEnv: false,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
  })

/** The bundle the proof serves: `--no-web` would drop the UI, so a passing serve proves the assets rode along. */
const buildBundle = (outDir: string, cwd: string) =>
  Effect.gen(function* () {
    const child = yield* spawn({ args: [cliBuild, '--no-binaries', '--out-dir', outDir], cwd, env: { HOME: cwd, MAOCODE_HOME: cwd, MAOCODE_OPEN: '0' } })
    yield* child.stdout.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const stderr = yield* child.stderr.pipe(Stream.decodeText, Stream.mkString)
    const code = Number(yield* child.exitCode)
    if (code !== 0) return yield* Effect.die(new Error(`the CLI bundle build exited ${code}: ${stderr}`))
  })

/** `mao serve` prints its address on stdout once bound; stderr is drained so the server never blocks on a pipe. */
const startServe = (options: { readonly bundle: string; readonly home: string; readonly cwd: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const child = yield* spawn({
      args: [options.bundle, 'serve', '--port', '0'],
      cwd: options.cwd,
      env: { ...options.env, HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_OPEN: '0' },
    })
    yield* child.stderr.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('http://')),
      Stream.runHead,
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`mao serve exited ${yield* child.exitCode} before printing its address`))
    return { child, url: line.value }
  })

/**
 * A one-use login link for the served origin, minted with the owner credential `mao serve` wrote to the scratch home's
 * secrets: the owner at their own machine, where `web.login` is served to that credential.
 */
const mintOwnerLink = (options: { readonly url: string; readonly home: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const token = (yield* fs.readFileString(path.join(options.home, 'secrets', 'SERVER_OWNER'))).trim()
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/web.login`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`web.login answered ${response.status}: ${body}`))
    const decoded: unknown = JSON.parse(body)
    if (typeof decoded !== 'object' || decoded === null || !('link' in decoded) || typeof decoded.link !== 'string')
      return yield* Effect.die(new Error(`web.login answered no link: ${body}`))
    return decoded.link
  })

const open = (browser: Browser, viewport: (typeof viewports)[number]) =>
  Effect.promise(() =>
    browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      reducedMotion: 'reduce',
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
    }),
  )

/**
 * Every frame the page sends on the kernel's socket, so the test reads what the panel asked for instead of guessing it
 * from what came back. The route proxies the real socket (a frame the test reads is still delivered) and leaves the
 * browser's own sockets alone: the served bundle carries no live-reload socket, and a second one would only double the
 * record.
 */
const recordFrames = (page: Page) =>
  Effect.sync(() => {
    const frames: Array<string> = []
    page.routeWebSocket(
      () => true,
      ws => {
        // The kernel's socket is the only one a served page dials; the dev server's live-reload socket shares the
        // origin and would only be recorded twice.
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        const server = ws.connectToServer()
        ws.onMessage(message => {
          const text = String(message)
          frames.push(text)
          server.send(text)
        })
      },
    )
    return frames
  })

/**
 * One frame the page sent, in the part this proof reads: an `Invoke` of `runs.elsewhere` with the input it carries. A
 * frame of any other kind fails this decode and reads as none, so only the panel's own calls are in the record.
 */
const InvokeElsewhere = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal('Invoke'),
    operation: Schema.Literal('runs.elsewhere'),
    input: Schema.optionalKey(Schema.Struct({ probe: Schema.optionalKey(Schema.Boolean) })),
  }),
)

/** The `runs.elsewhere` invocations the page sent, decoded: what the panel asked and with which input. */
const elsewhereCalls = (frames: ReadonlyArray<string>): ReadonlyArray<{ readonly probe: boolean | undefined }> =>
  frames.flatMap(frame =>
    Option.match(Schema.decodeUnknownOption(InvokeElsewhere)(frame), {
      onNone: () => [],
      onSome: invoke => [{ probe: invoke.input?.probe }],
    }),
  )

const screenshots = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'runs', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
    yield* writeScreenshotReported({ file: path.join(directory, name), bytes })
  })

/** A bounded wait that names the selector: an open-ended one only stalls until the test's own deadline. */
const seen = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout: 30_000 }))
const shown = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'visible', timeout: 30_000 }))
const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())
const textOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())

/** The palette action that opens a registered island's panel, by its own title. */
const palette = (page: Page, query: string) =>
  Effect.promise(async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await page.fill('#palette-input', query)
    // The active row, not the palette: the unfiltered list also holds rows, and Enter runs whichever row is active.
    await page.locator('#palette [role="option"][aria-selected="true"]', { hasText: new RegExp(`^${query}$`, 'iu') }).waitFor({ timeout: 0 })
    await page.press('#palette-input', 'Enter')
  })

describe('web: the Elsewhere panel on `mao serve`', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'starts from the local query, and one click asks the peers for the live check',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-elsewhere-served-' })
          const home = path.join(scratch, 'home')
          // The served process runs from an empty directory: `GET /` can only answer from the assets the bundle carries.
          const outside = path.join(scratch, 'outside')
          const bundle = path.join(scratch, 'bundle')
          for (const directory of [home, outside]) yield* fs.makeDirectory(directory, { recursive: true })

          yield* buildBundle(bundle, outside)
          const serve = yield* Effect.acquireRelease(startServe({ bundle: path.join(bundle, 'mao.mjs'), home, cwd: outside, env: {} }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []

          for (const viewport of viewports) {
            const page = yield* open(browser, viewport)
            page.on('pageerror', error => pageErrors.push(error.message))
            page.on('console', message => {
              if (message.type() === 'error') pageErrors.push(message.text())
            })
            // Before the first document, so the panel's own read is already on the record.
            const frames = yield* recordFrames(page)

            const link = yield* mintOwnerLink({ url: serve.url, home })
            if (viewport.touch) {
              yield* Effect.promise(() => page.goto(serve.url))
              yield* Effect.promise(() => page.locator('#login-code').waitFor({ timeout: 0 }))
              yield* Effect.promise(() => page.fill('#login-code', link))
              yield* Effect.promise(() => page.getByRole('button', { name: 'Sign in', exact: true }).click())
            } else {
              // A fresh document, as a link printed by `mao serve` opens in a browser.
              yield* Effect.promise(() => page.goto(link))
            }
            yield* seen(page, '#connection[data-status="connected"]')

            yield* palette(page, 'Open Running elsewhere')
            yield* shown(page, '[data-elsewhere-panel]')
            yield* seen(page, '[data-elsewhere-filter]')

            // The first answer is this installation's own data: no peer was asked, and the panel says so instead of
            // reading its own silence as an idle fleet.
            yield* seen(page, '[data-elsewhere-notice]')
            assert.match(
              yield* textOf(page, '[data-elsewhere-notice]'),
              /Checked this installation only/u,
              'the mount read says it covered this installation alone',
            )
            assert.match(
              yield* textOf(page, '[data-elsewhere-empty]'),
              /No places known here · Check now to ask paired places/u,
              'an empty local answer asks for the check instead of claiming nothing runs anywhere',
            )
            assert.strictEqual(yield* count(page, 'text=Nothing runs elsewhere'), 0, 'no universal-idle claim on a local answer')
            const initial = elsewhereCalls(frames)
            assert.isAtLeast(initial.length, 1, 'the page asked for runs.elsewhere over its own connection')
            assert.strictEqual(
              initial.every(call => call.probe !== true),
              true,
              'the mount read asks no peer: no { probe: true } before the click',
            )
            yield* shoot(page, `elsewhere-${viewport.name}.png`)

            // One click is the one probe, and it says so on the wire.
            yield* Effect.promise(() => page.locator('[data-elsewhere-probe]').click())
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.querySelector('[data-elsewhere-panel]')?.getAttribute('aria-busy') === 'false', { timeout: 30_000 }),
            )
            assert.strictEqual(
              elsewhereCalls(frames).some(call => call.probe === true),
              true,
              'one click dispatched { probe: true }',
            )
            // The check ran here — this server is the owner's own installation — so the panel draws its answer: the
            // "not asked" notice is gone, nothing claims the check was unavailable, and the empty line names what the
            // places checked reported instead of an idle fleet.
            assert.strictEqual(yield* count(page, '[data-elsewhere-notice]'), 0, 'a check that answered leaves no "not asked" notice')
            assert.strictEqual(
              yield* count(page, 'text=Live check unavailable on this connection'),
              0,
              'the check ran on this connection, so nothing says it was unavailable',
            )
            assert.match(
              yield* textOf(page, '[data-elsewhere-empty]'),
              /No active work reported by the places checked/u,
              'a check that found no active run says what it found',
            )
            assert.strictEqual(yield* count(page, 'text=Nothing runs elsewhere'), 0, 'no universal-idle claim after the check either')
            // Nothing on this answer comes from the team or share cache, so no row claims a cached state: the mark only
            // ever follows a row this installation holds from a cache, never a live read of its own inventory.
            assert.strictEqual(yield* count(page, 'text=/cached/'), 0, 'a live answer marks no row cached')

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: no refused read, no unhandled throw')
        }).pipe(Effect.scoped),
      // Builds the whole web UI inside the CLI bundle, boots a real `mao serve`, signs in, opens the panel from the
      // palette and clicks its one check at two viewports: cross-process work whose build takes 23-60 s on an idle
      // machine, and the shared checkout runs several agents' suites at once.
      420_000,
    )
  })
})
