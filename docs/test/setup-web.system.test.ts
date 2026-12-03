import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { chromium, type Page } from '@playwright/test'
import { Deferred, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const repo = `${import.meta.dirname}/../..`
/**
 * `mao setup --web` serves two pages and `--page` picks one: the docs profile builder (`docs/site/dist/builder/`) or the
 * setup app (`apps/setup/dist`, the default when this checkout built one). Each walk below names its page, so a build
 * sitting in the checkout never replaces the page a test asked for.
 */
const screenshots = globalThis.process?.env['MAOCODE_SCREENSHOTS'] === '1'
const artifacts = `${import.meta.dirname}/../artifacts`
const shoot = (page: Page, name: string) =>
  screenshots ? Effect.promise(() => page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: false, animations: 'disabled' })) : Effect.void

const node = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(host.execPath, args, { cwd: repo, stdin: 'ignore' }))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const output = `${stdout}${stderr}`
      const code = yield* handle.exitCode
      if (code !== 0) return yield* Effect.die(new Error(`${args.join(' ')} exited ${code}: ${output.slice(-1500)}`))
    }),
  )

/** The page to ask for. A walk names its page; `undefined` asks for the default (`apps/setup/dist` when it was built). */
type SetupPage = 'builder' | 'app'

/** When a file was last written, or 0 when it does not exist. */
const modifiedAt = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.stat(file).pipe(
      Effect.map(info => Option.getOrUndefined(info.mtime)?.getTime() ?? 0),
      Effect.orElseSucceed(() => 0),
    )
  })

/**
 * The docs site the builder page lives in, built when the page is missing or older than the builder's sources; the
 * catalog projection it generates is what the setup app copies in, so this also gives the setup app its entries.
 */
const ensureDocsBuilt = Effect.gen(function* () {
  const path = yield* Path.Path
  const [builtAt, editedAt, projectionAt] = yield* Effect.all(
    [
      modifiedAt(path.join(repo, 'docs', 'site', 'dist', 'builder', 'index.html')),
      modifiedAt(path.join(repo, 'docs', 'src', 'builder-view.ts')),
      modifiedAt(path.join(repo, 'docs', 'site', 'src', 'generated', 'catalog-projection.json')),
    ],
    { concurrency: 3 },
  )
  if (builtAt === 0 || projectionAt === 0 || editedAt > builtAt) yield* node([`${repo}/docs/src/main.ts`, 'build'])
})

/** `apps/setup/dist`, built when it is missing or older than the app's sources and the catalog it copies in. */
const ensureSetupAppBuilt = Effect.gen(function* () {
  const path = yield* Path.Path
  const directory = path.join(repo, 'apps', 'setup')
  const builtAt = yield* modifiedAt(path.join(directory, 'dist', 'index.html'))
  const catalogAt = yield* modifiedAt(path.join(directory, 'dist', 'catalog.json'))
  const sources = yield* Effect.all(
    ['index.html', 'src/main.ts', 'src/wizard.ts', 'src/paint.ts', 'src/bridge-client.ts', 'src/vite-config.ts', 'src/build.ts'].map(source =>
      modifiedAt(path.join(directory, source)),
    ),
    { concurrency: 7 },
  )
  const projectionAt = yield* modifiedAt(path.join(repo, 'docs', 'site', 'src', 'generated', 'catalog-projection.json'))
  const stale = builtAt === 0 || catalogAt === 0 || catalogAt < projectionAt || sources.some(source => source > builtAt)
  if (stale) yield* node([`${directory}/src/build.ts`])
})

/** `mao setup --web --port 0` on a fresh installation, killed with the scope: the printed URL and the home it writes. */
const setupWeb = (page?: SetupPage) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-web-' })
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [`${repo}/apps/cli/src/main.ts`, 'setup', '--web', '--port', '0', ...(page === undefined ? [] : ['--page', page])], {
        cwd: home,
        stdin: 'ignore',
        env: { MAOCODE_HOME: home, HOME: home, NO_COLOR: '1', MAOCODE_OPEN: '0' },
        extendEnv: false,
      }),
    )
    yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
    const url = yield* Deferred.make<string>()
    yield* Effect.forkScoped(
      Stream.runForEach(Stream.splitLines(Stream.decodeText(child.stdout)), line => {
        const found = /^ready +setup: (http:\/\/\S+)/u.exec(line)?.[1]
        return found === undefined ? Effect.void : Deferred.succeed(url, found)
      }),
    )
    const printed = yield* Effect.raceFirst(
      Deferred.await(url),
      Effect.flatMap(child.exitCode, code => Effect.die(new Error(`mao setup --web exited ${code}`))),
    )
    const parsed = new URL(printed)
    return { url: printed, base: parsed.origin, bootstrap: parsed.hash.replace(/^#/u, ''), home }
  })

/** Trades the printed fragment for the session cookie plus the CSRF token every later call needs. */
const setupSession = (server: { readonly base: string; readonly bootstrap: string }) =>
  Effect.promise(async () => {
    const response = await fetch(`${server.base}/api/setup/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.base },
      body: JSON.stringify({ bootstrap: server.bootstrap }),
    })
    const body = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(await response.json())
    const cookie = (response.headers.getSetCookie()[0] ?? '').split(';')[0] ?? ''
    return { status: response.status, body, cookie, csrf: typeof body['csrf'] === 'string' ? body['csrf'] : '' }
  })

interface SetupSession {
  readonly cookie: string
  readonly csrf: string
}

const Body = Schema.Record(Schema.String, Schema.Json)
const api = (options: { readonly base: string; readonly route: string; readonly session?: SetupSession; readonly body?: unknown; readonly origin?: string }) =>
  Effect.promise(async () => {
    const session = options.session
    const headers = new Headers()
    if (session !== undefined) {
      headers.set('cookie', session.cookie)
      headers.set('x-maocode-csrf', session.csrf)
    }
    const request: RequestInit = { method: options.body === undefined ? 'GET' : 'POST', headers }
    if (options.body !== undefined) {
      headers.set('content-type', 'application/json')
      headers.set('origin', options.origin ?? options.base)
      request.body = JSON.stringify(options.body)
    }
    const response = await fetch(`${options.base}/api/setup/${options.route}`, request)
    return { status: response.status, body: Schema.decodeUnknownSync(Body)(await response.json()) }
  })

const exportOf = (settings: ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>) => ({
  format: 'maocode.config',
  version: 1,
  exportedAt: '2026-11-25T00:00:00.000Z',
  selection: { plugins: null, keys: null },
  settings: settings.map(setting => ({ ...setting, scope: 'installation' })),
  plugins: null,
  secrets: [],
})

describe('mao setup --web', () => {
  // One `mao setup --web` process (a runtime boot), a dozen loopback requests, and a config file written in between.
  it.live(
    'applies a reviewed plan through config.import and profiles.import, and refuses a plan the config drifted from',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        // This walk only calls the API, but `--web` serves a page: name the builder, which this checkout can build, so a
        // missing `apps/setup/dist` cannot refuse the command and a built one cannot change what the walk runs.
        yield* ensureDocsBuilt
        const server = yield* setupWeb('builder')
        // 401 is the bridge saying "no session"; 403 is a session it has, used wrongly (another Origin, another CSRF).
        const noSession = yield* api({ ...server, route: 'state' })
        assert.strictEqual(noSession.status, 401)
        assert.strictEqual(noSession.body['error'], 'no setup session')

        const opened = yield* setupSession(server)
        assert.strictEqual(opened.status, 200, JSON.stringify(opened.body))
        const session: SetupSession = { cookie: opened.cookie, csrf: opened.csrf }

        const wrongCsrf = yield* api({ ...server, session: { ...session, csrf: 'nope' }, route: 'state' })
        assert.strictEqual(wrongCsrf.status, 403)
        assert.strictEqual(wrongCsrf.body['error'], 'missing or wrong CSRF token')
        const foreign = yield* api({
          ...server,
          session,
          route: 'review',
          body: { target: 'installation', document: exportOf([]) },
          origin: 'http://evil.example',
        })
        assert.strictEqual(foreign.status, 403)
        assert.strictEqual(foreign.body['error'], 'refused Origin http://evil.example')

        const reviewed = yield* api({
          ...server,
          session,
          route: 'review',
          body: { target: 'installation', document: exportOf([{ key: 'backlog.enabled', value: true }]) },
        })
        assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.body))
        assert.include(JSON.stringify(reviewed.body['preview']), '"key":"backlog.enabled"')
        assert.notInclude(yield* fs.readFileString(`${server.home}/config.json`).pipe(Effect.orElseSucceed(() => '')), 'backlog', 'a review writes nothing')
        const applied = yield* api({ ...server, session, route: 'apply', body: { planId: reviewed.body['planId'] } })
        assert.strictEqual(applied.status, 200, JSON.stringify(applied.body))
        assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(`${server.home}/config.json`)), { plugins: { builtin: { backlog: { enabled: true } } } })
        const replay = yield* api({ ...server, session, route: 'apply', body: { planId: reviewed.body['planId'] } })
        assert.strictEqual(replay.status, 404, 'a plan applies once')

        // Drift: the config changes between Review and Apply, so the reviewed diff is no longer what would be written.
        const stale = yield* api({
          ...server,
          session,
          route: 'review',
          body: { target: 'installation', document: exportOf([{ key: 'goals.defaultMaxRounds', value: 40 }]) },
        })
        assert.strictEqual(stale.status, 200)
        yield* fs.writeFileString(
          `${server.home}/config.json`,
          JSON.stringify({ plugins: { builtin: { backlog: { enabled: true }, goals: { config: { defaultMaxRounds: 12 } } } } }),
        )
        const drifted = yield* api({ ...server, session, route: 'apply', body: { planId: stale.body['planId'] } })
        assert.strictEqual(drifted.status, 409, JSON.stringify(drifted.body))
        assert.strictEqual(drifted.body['error'], 'the configuration changed since you reviewed it')
        assert.include(yield* fs.readFileString(`${server.home}/config.json`), '"defaultMaxRounds":12', 'nothing was written')

        const profile = { format: 'maocode.profile', version: 1, name: 'alex', config: { plugins: { builtin: { tracing: { enabled: true } } } } }
        const profileReview = yield* api({ ...server, session, route: 'review', body: { target: 'profile', document: profile, use: true } })
        assert.strictEqual(profileReview.status, 200, JSON.stringify(profileReview.body))
        const profileApplied = yield* api({ ...server, session, route: 'apply', body: { planId: profileReview.body['planId'] } })
        assert.strictEqual(profileApplied.status, 200, JSON.stringify(profileApplied.body))
        const written = Schema.decodeUnknownSync(Schema.Struct({ file: Schema.String }))(profileApplied.body['applied'])
        assert.include(yield* fs.readFileString(written.file), '"name": "alex"')
        assert.include(JSON.stringify(profileApplied.body['used']), '"name":"alex"')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )

  // Builds the site when its build is missing or older than the builder's sources, then one `mao setup --web --page
  // builder` per viewport driven through Chromium: the walk names the builder, so an `apps/setup/dist` sitting in the
  // checkout cannot replace the page it drives.
  it.live(
    'the builder page walks Check → Preset → Review → Apply → Done and the installation ends up with the choice',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* ensureDocsBuilt
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          launched => Effect.promise(() => launched.close()),
        )
        for (const each of [
          { name: 'desktop', viewport: { width: 1280, height: 860 }, plugin: 'backlog' },
          { name: 'phone', viewport: { width: 390, height: 844 }, plugin: 'prompt-stash' },
        ] as const) {
          const server = yield* setupWeb('builder')
          const context = yield* Effect.promise(() => browser.newContext({ viewport: each.viewport }))
          const page = yield* Effect.promise(() => context.newPage())
          const errors: Array<string> = []
          page.on('pageerror', error => errors.push(error.message))
          yield* Effect.promise(() => page.goto(server.url))
          yield* Effect.promise(() => page.locator('[data-setup-steps][data-current="Preset"]').waitFor())
          assert.notInclude(page.url(), 'token=', 'the token leaves the address bar')
          yield* shoot(page, `${each.name}-setup-01-check`)
          const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
          assert.strictEqual(overflow, 0, 'the setup page never scrolls sideways')
          yield* Effect.promise(() => page.locator(`[data-toggle="${each.plugin}"]`).check())
          yield* Effect.promise(() => page.locator('[data-setup="review"]').click())
          yield* Effect.promise(() => page.locator('[data-setup-steps][data-current="Review"]').waitFor())
          assert.include(yield* Effect.promise(() => page.locator('[data-setup-preview]').innerText()), `${each.plugin}.enabled`)
          yield* Effect.promise(() => page.locator('[data-setup-panel]').scrollIntoViewIfNeeded())
          yield* shoot(page, `${each.name}-setup-02-review`)
          yield* Effect.promise(() => page.locator('[data-setup="apply"]').click())
          yield* Effect.promise(() => page.locator('[data-setup-steps][data-current="Done"]').waitFor())
          yield* shoot(page, `${each.name}-setup-03-done`)
          assert.include(yield* fs.readFileString(`${server.home}/config.json`), `"${each.plugin}"`)
          assert.deepStrictEqual(errors, [])
          yield* Effect.promise(() => context.close())
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  )

  // The second page `mao setup --web` serves: `apps/setup`, built here when the checkout has no dist, driven through
  // Chromium from the printed link with no `--page`, so the default that prefers it is what this walk proves.
  it.live(
    'the setup app walks welcome → built-ins → key → review → done and the installation ends up with the choice',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        // The app's picker reads the catalog the docs build projects, so the projection comes first.
        yield* ensureDocsBuilt
        yield* ensureSetupAppBuilt
        const server = yield* setupWeb()
        const shell = yield* Effect.promise(() => fetch(`${server.base}/`))
        assert.strictEqual(shell.status, 200, 'a built setup app is the default page')
        assert.include(yield* Effect.promise(() => shell.text()), '<div id="setup">')
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          launched => Effect.promise(() => launched.close()),
        )
        const context = yield* Effect.acquireRelease(
          Effect.promise(() => browser.newContext({ viewport: { width: 1280, height: 900 } })),
          opened => Effect.promise(() => opened.close()),
        )
        const page = yield* Effect.promise(() => context.newPage())
        const errors: Array<string> = []
        page.on('pageerror', error => errors.push(error.message))
        const overflow = () => Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        yield* Effect.promise(() => page.goto(server.url))
        yield* Effect.promise(() => page.locator('button[data-action="start"]').waitFor())
        assert.strictEqual(new URL(page.url()).hash, '', 'the token leaves the address bar')
        assert.strictEqual(yield* overflow(), 0, 'the setup app never scrolls sideways')
        yield* Effect.promise(() => page.locator('button[data-action="start"]').click())
        yield* Effect.promise(() => page.locator('[data-step="plugins"][data-state="current"]').waitFor())
        // The picker is the catalog: filtering keeps the switch it names and drops the ones it does not.
        yield* Effect.promise(() => page.locator('[data-field="plugin-filter"]').fill('backlog'))
        yield* Effect.promise(() => page.locator('div[data-plugin="backlog"]').waitFor())
        assert.strictEqual(yield* Effect.promise(() => page.locator('div[data-plugin="advisor"]').count()), 0)
        yield* Effect.promise(() => page.locator('button[data-action="toggle"][data-plugin="backlog"]').click())
        assert.strictEqual(
          yield* Effect.promise(() => page.locator('button[data-action="toggle"][data-plugin="backlog"]').getAttribute('aria-pressed')),
          'true',
        )
        yield* Effect.promise(() => page.locator('button[data-action="to-key"]').click())
        yield* Effect.promise(() => page.locator('[data-step="key"][data-state="current"]').waitFor())
        yield* Effect.promise(() => page.locator('button[data-action="skip-key"]').click())
        yield* Effect.promise(() => page.locator('[data-step="review"][data-state="current"]').waitFor())
        assert.include(yield* Effect.promise(() => page.locator('[aria-label="review the change"]').innerText()), 'mao config set backlog.enabled true')
        yield* Effect.promise(() => page.locator('button[data-action="review"]').click())
        yield* Effect.promise(() => page.locator('button[data-action="apply"]:enabled').waitFor())
        assert.include(yield* Effect.promise(() => page.locator('[aria-label="review the change"]').innerText()), 'backlog.enabled')
        yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
        assert.strictEqual(yield* overflow(), 0, 'the setup app never scrolls sideways on a phone either')
        yield* Effect.promise(() => page.locator('button[data-action="apply"]').click())
        yield* Effect.promise(() => page.locator('[data-step="applied"][data-state="current"]').waitFor())
        assert.include(yield* fs.readFileString(`${server.home}/config.json`), '"backlog"')
        yield* Effect.promise(() => page.locator('button[data-action="finish"]').click())
        yield* Effect.promise(() => page.waitForFunction(() => document.querySelector('#setup')?.textContent?.includes('setup finished') === true))
        assert.deepStrictEqual(errors, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    180_000,
  )
})
