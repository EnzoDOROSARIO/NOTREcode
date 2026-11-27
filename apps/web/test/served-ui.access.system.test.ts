import { assert, beforeAll, describe, it } from '@effect/vitest'
import { chromium, type Browser, type Page } from '@playwright/test'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { platform } from './dev-session.ts'

/**
 * "Request access" on the served sign-in page, two browser viewports and a real `mao serve`: the visitor asks, the owner
 * approves from outside the page (the command the inbox names), and the page signs itself in through the poll. A second
 * round denies the request and proves the page says so and falls back to a login link.
 * `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/served-{desktop,phone}-access-0{1-request,2-approved,3-denied}.png`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`
const repoRoot = `${import.meta.dirname}/../../..`
const ownerToken = 'owner-token-4f2c'

const screenshots = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'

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

/** `mao serve` prints its address on stdout once bound; stderr is drained so the server never blocks on a pipe. */
const startServe = (options: { readonly home: string; readonly userHome: string }) =>
  Effect.gen(function* () {
    const child = yield* spawn({
      args: [cliMain, 'serve', '--port', '0'],
      cwd: repoRoot,
      env: { HOME: options.userHome, MAOCODE_HOME: options.home, MAOCODE_OPEN: '0', MAOCODE_SECRET_OWNER: ownerToken },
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

const invoke = (url: string, operation: string, input: Schema.Json) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${url}/invoke/${operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${operation} answered ${response.status}: ${body}`))
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(body)
    if (Option.isNone(decoded)) return yield* Effect.die(new Error(`${operation} answered no JSON object: ${body}`))
    return decoded.value
  })

const PendingList = Schema.Struct({ requests: Schema.Array(Schema.Struct({ id: Schema.String, matchCode: Schema.String })) })
const firstRequest = (body: Schema.Json) => Schema.decodeUnknownSync(PendingList)(body).requests[0]

const OwnedLink = Schema.Struct({ link: Schema.String })
const mintLink = (url: string) => Effect.map(invoke(url, 'web.login', { origin: url }), body => Schema.decodeUnknownSync(OwnedLink)(body).link)

/** The owner's own page: signs in from a link, then approves through the Access requests panel, not through the API. */
const approveFromThePanel = (browser: Browser, url: string, match: string) =>
  Effect.gen(function* () {
    const page = yield* open(browser, viewports[0])
    const link = yield* mintLink(url)
    yield* Effect.promise(() => page.goto(link))
    yield* connected(page)
    yield* Effect.promise(() => page.keyboard.press(globalThis.process.platform === 'darwin' ? 'Meta+k' : 'Control+k'))
    // The list re-renders as the filter applies: click only once the first row is the panel, never a row still moving.
    yield* Effect.promise(() => page.locator('#palette-input').fill('Access requests'))
    const row = page.locator('#palette-list [role="option"]').first().filter({ hasText: 'Access requests' })
    yield* Effect.promise(() => row.waitFor({ timeout: 0 }))
    yield* Effect.promise(() => row.click())
    yield* Effect.promise(() => page.locator('#access-panel').waitFor({ timeout: 0 }))
    const shown = yield* Effect.promise(() => page.locator('#access-panel [data-access-match]').first().getAttribute('data-access-match'))
    assert.strictEqual(shown, match, 'the owner panel shows the code the browser shows')
    yield* Effect.promise(() => page.locator('#access-panel [data-access-action="approve"]').first().click())
    yield* Effect.promise(() => page.locator('#access-panel [role="status"]', { hasText: 'Approved' }).waitFor({ timeout: 0 }))
    yield* Effect.promise(() => page.close())
  })

const open = (browser: Browser, viewport: (typeof viewports)[number]) =>
  Effect.promise(async () => {
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      reducedMotion: 'reduce',
      permissions: ['clipboard-read', 'clipboard-write'],
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
    })
    return page
  })

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() =>
      page.screenshot({ path: path.join(directory, name), fullPage: true, animations: 'disabled', style: '#foldkit-devtools { display: none }' }),
    )
  })

const connected = (page: Page) => Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 0 }))

/** One request from the page, and the match code it shows; the owner approves it out-of-band afterward. */
const askForAccess = (page: Page, name: string, home: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('#login').waitFor({ timeout: 0 }))
    yield* Effect.promise(() => page.fill('#login-name', name))
    yield* Effect.promise(() => page.locator('#login-request').click())
    const match = yield* Effect.promise(() => page.locator('#login-waiting [data-access-match]').getAttribute('data-access-match'))
    assert.match(match ?? '', /^[a-z]+(-[a-z]+){3}$/u, 'the page shows the four-word match code')
    // The server runs on a non-default home: the page shows the bare command and says so in words, never the path.
    const command = yield* Effect.promise(() => page.locator('#login-approve-command').textContent())
    assert.strictEqual(command, `mao approve ${match ?? ''}`)
    yield* Effect.promise(() => page.locator('#login-other-home').waitFor({ state: 'visible', timeout: 0 }))
    const html = yield* Effect.promise(() => page.content())
    assert.notInclude(html, home, 'the unauthenticated page never shows the server home path')
    yield* Effect.promise(() => page.locator('#login-copy-command').click())
    yield* Effect.promise(() => page.locator('#login-copy-command', { hasText: 'Copied' }).waitFor({ timeout: 0 }))
    const copied = yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.readText()))
    assert.strictEqual(copied, command, 'the copy button puts the command on the clipboard')
    return match
  })

describe('web: requesting access from the sign-in page', () => {
  beforeAll(
    () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const index = path.join(repoRoot, 'apps/web/dist/index.html')
            if (yield* fs.exists(index)) return
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const child = yield* spawner.spawn(ChildProcess.make(globalThis.process.execPath, ['apps/web/src/build.ts'], { cwd: repoRoot, extendEnv: true }))
            const [stderr, exitCode] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode], { concurrency: 'unbounded' })
            assert.strictEqual(exitCode, 0, `node apps/web/src/build.ts built the served UI: ${stderr}`)
          }).pipe(Effect.provide(platform)),
        ),
      ),
    180_000,
  )

  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a visitor asks, the owner approves, and the page signs in; a refused request says so and falls back to a link',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-access-' })
          // Not `$HOME/.maocode`: the waiting page must hint at the other home without naming it.
          const home = path.join(scratch, 'server-home')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            `${JSON.stringify(
              {
                participant: { id: 'owner', kind: 'human' },
                server: {
                  host: '127.0.0.1',
                  port: 0,
                  expose: ['@default', '@ui', '@admin'],
                  tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }],
                },
              },
              null,
              2,
            )}\n`,
          )
          const serve = yield* Effect.acquireRelease(startServe({ home, userHome: scratch }), ({ child }) => child.kill().pipe(Effect.ignore))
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

            yield* Effect.promise(() => page.goto(serve.url))
            const match = yield* askForAccess(page, 'Visitor', home)
            yield* shoot(page, `served-${viewport.name}-access-01-request.png`)

            const pending = firstRequest(yield* invoke(serve.url, 'web.accessRequests', {}))
            assert.strictEqual(pending?.matchCode, match, 'the owner sees the code the browser shows')
            // Desktop approves from the owner's own page through the Access requests panel; the phone path proves the
            // out-of-band approval the inbox notification names still signs it in.
            if (viewport.touch) yield* invoke(serve.url, 'web.approveAccess', { id: pending?.id ?? '', as: 'owner' })
            else yield* approveFromThePanel(browser, serve.url, match ?? '')

            yield* connected(page)
            assert.isFalse(page.url().includes('#login'), 'the code is out of the URL once the page signs in')
            const stored = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('maocode.session') !== null))
            assert.isTrue(stored, 'the approved session is kept like a redeemed link')
            yield* shoot(page, `served-${viewport.name}-access-02-approved.png`)

            // A second visit starts signed out: ask again, refuse it, and the page names the fallback.
            yield* Effect.promise(() =>
              page.evaluate(() => {
                globalThis.localStorage.clear()
                globalThis.sessionStorage.clear()
              }),
            )
            yield* Effect.promise(() => page.reload())
            yield* askForAccess(page, 'Refused visitor', home)
            const second = firstRequest(yield* invoke(serve.url, 'web.accessRequests', {}))
            yield* invoke(serve.url, 'web.denyAccess', { id: second?.id ?? '' })
            yield* Effect.promise(() => page.locator('#login-error', { hasText: 'refused' }).waitFor({ timeout: 0 }))
            yield* Effect.promise(() => page.locator('#login-code').waitFor({ state: 'visible', timeout: 0 }))
            const again = yield* Effect.promise(() => page.locator('#login-request').isVisible())
            assert.isTrue(again, 'the page offers to ask again')
            yield* shoot(page, `served-${viewport.name}-access-03-denied.png`)

            if (viewport.width === 390) {
              const overflow = yield* Effect.promise(() =>
                page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })),
              )
              assert.strictEqual(overflow.scroll, overflow.client, 'the page does not scroll sideways at 390 px')
            }
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: no CSP refusal, no unhandled throw')
        }).pipe(Effect.scoped),
      // Builds the page when missing, boots a real `mao serve`, and drives two browsers through two requests each.
      180_000,
    )
  })
})
