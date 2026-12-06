import { assert, describe, it } from '@effect/vitest'
import { chromium, type Browser, type Page } from '@playwright/test'
import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { platform } from './dev-session.ts'
import { stopSupervisorOnClose } from './scratch-supervisor.ts'
import { servedBundle, setupLeft } from './served-app.ts'

/**
 * The Invite panel on the real thing, two processes plus a browser: a real `mao serve` from the run's shared bundle
 * (`served-app.ts`), which carries this checkout's page in memory, answers it from a scratch home whose `server.expose` names `@ui`. The owner
 * signs in from a `web.login` link, a `threads new --remote-url` thread appears in the sidebar without a reload, and the
 * palette's "Invite people to this thread" opens the island: pick a member who can approve, name one person, create the
 * link and read it with its QR code, then revoke it and see the row say so. At 1280 and 390 px, the phone's controls
 * measured at the 44 px touch target. `MAOCODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/invite-{desktop,phone}-0{1-sheet,2-created,3-revoked}.png`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`
const publicUrl = 'https://mates.tail1234.ts.net:7340'
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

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

/**
 * `mao serve` prints its address on stdout once bound; stderr is drained so the server never blocks on a pipe. A source
 * `mao serve` would read `apps/web/dist` once, on the first request, while other system files rebuild it (`emptyOutDir`):
 * a read that met an emptied dist kept a blank page for the server's whole life.
 */
const startServe = (options: { readonly bundle: string; readonly home: string; readonly outside: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const child = yield* spawn({
      args: [options.bundle, 'serve', '--port', '0'],
      cwd: options.outside,
      env: {
        ...options.env,
        PATH: globalThis.process.env['PATH'] ?? '',
        HOME: options.home,
        MAOCODE_HOME: options.home,
        MAOCODE_PROJECT: options.outside,
        MAOCODE_OPEN: '0',
      },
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

/** One command in another installation (`HOME`, so it never reads this checkout's config), as that home's participant. */
const runMao = (options: {
  readonly home: string
  readonly outside: string
  readonly env: Readonly<Record<string, string>>
  readonly args: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const child = yield* spawn({
      args: [cliMain, ...options.args],
      cwd: options.outside,
      env: { ...options.env, PATH: globalThis.process.env['PATH'] ?? '', HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_OPEN: '0' },
    })
    yield* child.stdout.pipe(Stream.decodeText, Stream.runDrain, Effect.forkScoped)
    const stderr = yield* child.stderr.pipe(Stream.decodeText, Stream.mkString)
    const code = Number(yield* child.exitCode)
    if (code !== 0) return yield* Effect.die(new Error(`mao ${options.args.join(' ')} exited ${code}: ${stderr}`))
  })

/** A one-use link for this server, minted by its owner token and pointed at the address the test's browser reaches. */
const mintLink = (options: { readonly url: string; readonly token: string }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/web.login`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ origin: options.url }),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`web.login answered ${response.status}: ${body}`))
    const decoded: unknown = JSON.parse(body)
    if (typeof decoded !== 'object' || decoded === null || !('link' in decoded) || typeof decoded.link !== 'string')
      return yield* Effect.die(new Error(`web.login answered no link: ${body}`))
    return decoded.link
  })

const connected = (page: Page) => Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 0 }))

const screenshots = globalThis.process?.env.MAOCODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() => page.screenshot({ path: path.join(directory, name), fullPage: true, animations: 'disabled' }))
  })

const fill = (page: Page, selector: string, value: string) => Effect.promise(() => page.fill(selector, value))

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

/** Opens the panel from the palette, as a person finds it: the row names the focus thread's invitation sheet. */
const openFromPalette = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(async () => {
      await page.keyboard.press(`${modKey}+k`)
      await page.locator('#palette-input').waitFor({ timeout: 0 })
      await page.fill('#palette-input', 'Invite people')
      const row = page.locator('#palette-list [role="option"]', { hasText: 'Invite people to this thread' }).first()
      await row.waitFor({ timeout: 0 })
      await row.click()
      await page.locator('[data-invites-panel] [data-invite="open"]').waitFor({ timeout: 0 })
    })
  })

/** Opens the fixture's thread: a phone shows the list from the switcher's Threads tab first. */
const openThread = (page: Page, viewport: (typeof viewports)[number], title: string) =>
  Effect.gen(function* () {
    if (viewport.touch) yield* Effect.promise(() => page.locator('[data-wb-switch]', { hasText: /^Threads$/u }).click())
    yield* Effect.promise(async () => {
      // Nothing was sent in it yet, so the list folds it into Empty drafts (83fa94940) once its facts arrive: unfold it.
      const drafts = page.locator('#threads [data-extra-group="drafts"]')
      await drafts.waitFor({ state: 'attached', timeout: 0 })
      const folded = drafts.locator('button[aria-expanded="false"]')
      if ((await folded.count()) > 0) await folded.click()
      const row = page.locator('#threads li[data-thread]', { hasText: title })
      await row.waitFor({ state: 'attached', timeout: 0 })
      await row.locator('button').first().click()
      await page.locator('#thread-title', { hasText: title }).waitFor({ timeout: 0 })
    })
  })

describe('web: the Invite panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the owner creates an invite at 1280 and 390 px, copies its link and revokes it',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-invite-' })
          const serveHome = path.join(scratch, 'serve-home')
          const remoteHome = path.join(scratch, 'remote-home')
          // The served process runs outside a checkout's project: `threads new --remote-url` names the thread's project.
          const outside = path.join(scratch, 'outside')
          for (const directory of [serveHome, remoteHome, outside]) yield* fs.makeDirectory(directory, { recursive: true })
          const ownerToken = `owner-${crypto.randomUUID()}`
          const macToken = `mac-${crypto.randomUUID()}`
          yield* fs.writeFileString(
            path.join(serveHome, 'config.json'),
            `${JSON.stringify(
              setupLeft({
                participant: { id: 'owner', kind: 'human' },
                server: {
                  host: '127.0.0.1',
                  port: 0,
                  tokens: [
                    { token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } },
                    { token: 'secret:MAC', participant: { id: 'mac', kind: 'human' } },
                  ],
                  // @admin mints the owner's login link over the transport (web.login is an owner write).
                  expose: ['@default', '@ui', '@admin'],
                },
                // The invitation link is built on the address a guest's browser reaches; the login link names loopback
                // itself, so the test can mint both against one server.
                plugins: { builtin: { 'web-auth': { config: { publicUrl } } } },
              }),
              null,
              2,
            )}\n`,
          )
          yield* fs.writeFileString(
            path.join(remoteHome, 'config.json'),
            `${JSON.stringify({ server: { tokens: [{ token: 'secret:MAC', participant: { id: 'mac', kind: 'human' } }] } }, null, 2)}\n`,
          )

          const bundle = path.join(yield* servedBundle, 'mao.mjs')
          yield* stopSupervisorOnClose({ home: serveHome, cli: bundle })
          yield* stopSupervisorOnClose({ home: remoteHome })
          const serve = yield* Effect.acquireRelease(
            startServe({ bundle, home: serveHome, outside, env: { MAOCODE_SECRET_OWNER: ownerToken, MAOCODE_SECRET_MAC: macToken } }),
            ({ child }) => child.kill().pipe(Effect.ignore),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            (instance: Browser) => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []

          for (const viewport of viewports) {
            const context = yield* Effect.acquireRelease(
              Effect.promise(() =>
                browser.newContext({
                  viewport: { width: viewport.width, height: viewport.height },
                  reducedMotion: 'reduce',
                  hasTouch: viewport.touch,
                  isMobile: viewport.touch,
                  permissions: ['clipboard-read', 'clipboard-write'],
                }),
              ),
              instance => Effect.promise(() => instance.close()),
            )
            const page = yield* Effect.acquireRelease(
              Effect.promise(() => context.newPage()),
              current => Effect.promise(() => current.close()),
            )
            page.on('pageerror', error => pageErrors.push(error.message))
            page.on('console', message => {
              if (message.type() === 'error') pageErrors.push(message.text())
            })

            // Sign in: the desktop follows the printed link, a phone pastes it into the page's own field.
            const link = yield* mintLink({ url: serve.url, token: ownerToken })
            if (viewport.touch) {
              yield* Effect.promise(() => page.goto(serve.url))
              yield* Effect.promise(() => page.locator('#login').waitFor({ timeout: 0 }))
              yield* fill(page, '#login-code', link)
              yield* Effect.promise(() => page.getByRole('button', { name: 'Sign in', exact: true }).click())
            } else {
              yield* Effect.promise(() => page.goto(link))
            }
            yield* connected(page)

            // Another installation creates the thread: it appears without a reload, then the palette opens its sheet.
            const title = `Pairing ${viewport.name}`
            yield* runMao({
              home: remoteHome,
              outside,
              env: { MAOCODE_SECRET_MAC: macToken },
              args: ['threads', 'new', title, '--remote-url', serve.url],
            })
            yield* openThread(page, viewport, title)
            yield* openFromPalette(page)

            yield* Effect.promise(() => page.locator('[data-invite="open"]').click())
            yield* Effect.promise(() => page.locator('[data-invite-sheet]').waitFor({ timeout: 0 }))
            // A member who may also approve, for one named person: every choice the sheet offers once.
            yield* Effect.promise(() => page.locator('[data-invite-role="member"]').click())
            yield* Effect.promise(() => page.locator('#invite-approve').click())
            yield* Effect.promise(() => page.locator('[data-invite-target="person"]').click())
            yield* fill(page, '#invite-name', 'Bea')
            if (viewport.touch) {
              for (const selector of [
                '[data-invite-role="viewer"]',
                '[data-invite-role="member"]',
                '[data-invite-target="person"]',
                '[data-invite-target="anyone"]',
                '[data-invite="create"]',
                '[data-invite="close"]',
              ])
                yield* seeTouchTarget(page, selector)
            }
            yield* shoot(page, `invite-${viewport.name}-01-sheet.png`)

            yield* Effect.promise(() => page.locator('[data-invite="create"]').click())
            yield* Effect.promise(() => page.locator('[data-invite="link"]').waitFor({ timeout: 0 }))
            const created = yield* Effect.promise(() => page.locator('[data-invite="link"]').inputValue())
            assert.match(created, new RegExp(`^${publicUrl.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/\\?thread=[0-9a-f-]{36}#login=[A-Za-z0-9_-]{43}$`, 'u'))
            const qr = yield* Effect.promise(() => page.locator('[data-invite-qr]').getAttribute('data-qr-modules'))
            assert.isAtLeast(Number(qr), 21, 'the link comes with a scannable QR code')
            if (viewport.touch) yield* seeTouchTarget(page, '[data-invite="copy"]')
            yield* shoot(page, `invite-${viewport.name}-02-created.png`)

            // Copy puts the exact link on the clipboard.
            yield* Effect.promise(() => page.locator('[data-invite="copy"]').click())
            yield* Effect.promise(() => page.locator('[data-invite="copy"]', { hasText: 'Copied' }).waitFor({ timeout: 0 }))
            const copied = yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.readText()))
            assert.strictEqual(copied, created, 'Copy puts the invitation link on the clipboard')

            yield* Effect.promise(() => page.locator('[data-invite="close"]').click())
            const row = page.locator('[data-invite-row]')
            yield* Effect.promise(() => row.waitFor({ state: 'attached', timeout: 0 }))
            assert.strictEqual(yield* Effect.promise(() => row.count()), 1, 'the created invitation is in the list')
            assert.strictEqual(yield* Effect.promise(() => row.getAttribute('data-invite-status')), 'pending')
            assert.include(yield* Effect.promise(() => row.innerText()), 'Member (can approve) · one person · Bea')

            // Revoke asks first.
            yield* Effect.promise(() => page.locator('[data-invite="revoke"]').click())
            yield* Effect.promise(() => page.locator('#page-dialog').waitFor({ timeout: 0 }))
            if (viewport.touch) {
              yield* seeTouchTarget(page, '[data-invite="revoke"]')
              yield* seeTouchTarget(page, '#page-dialog-confirm')
              yield* seeTouchTarget(page, '#page-dialog-cancel')
            }
            yield* Effect.promise(() => page.locator('#page-dialog-confirm').click())
            yield* Effect.promise(() => page.locator('[data-invite-state="revoked"]').waitFor({ timeout: 0 }))
            yield* shoot(page, `invite-${viewport.name}-03-revoked.png`)

            if (viewport.width === 390) {
              const overflow = yield* Effect.promise(() =>
                page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })),
              )
              assert.strictEqual(overflow.scroll, overflow.client, 'the page does not scroll sideways at 390 px')
            }
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: no CSP refusal, no unhandled throw')
        }).pipe(Effect.scoped),
      // Builds or waits for the run's shared bundle, boots a real `mao serve` from it, signs in twice and runs two remote CLI
      // thread creations; the work is cross-process and the machine may be loaded.
      240_000,
    )
  })
})
