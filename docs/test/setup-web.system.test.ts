import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { chromium, type Page } from '@playwright/test'
import { Deferred, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const repo = `${import.meta.dirname}/../..`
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

/** `mao setup --web --port 0` on a fresh installation, killed with the scope: the printed URL and the home it writes. */
const setupWeb = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-web-' })
  const child = yield* spawner.spawn(
    ChildProcess.make(host.execPath, [`${repo}/apps/cli/src/main.ts`, 'setup', '--web', '--port', '0'], {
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
      const found = /^setup: (http:\/\/\S+)/u.exec(line)?.[1]
      return found === undefined ? Effect.void : Deferred.succeed(url, found)
    }),
  )
  const printed = yield* Effect.raceFirst(
    Deferred.await(url),
    Effect.flatMap(child.exitCode, code => Effect.die(new Error(`mao setup --web exited ${code}`))),
  )
  const parsed = new URL(printed)
  return { url: printed, base: parsed.origin, token: parsed.searchParams.get('token') ?? '', home }
})

const Body = Schema.Record(Schema.String, Schema.Json)
const api = (options: { readonly base: string; readonly token: string; readonly route: string; readonly body?: unknown; readonly origin?: string }) =>
  Effect.promise(async () => {
    const response = await fetch(`${options.base}/api/setup/${options.route}`, {
      method: options.body === undefined ? 'GET' : 'POST',
      headers: {
        'x-maocode-setup-token': options.token,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json', origin: options.origin ?? options.base }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    })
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
        const server = yield* setupWeb

        const noToken = yield* api({ ...server, token: 'nope', route: 'state' })
        assert.strictEqual(noToken.status, 403)
        const foreign = yield* api({ ...server, route: 'review', body: { target: 'installation', document: exportOf([]) }, origin: 'http://evil.example' })
        assert.strictEqual(foreign.status, 403)
        assert.strictEqual(foreign.body['error'], 'refused Origin http://evil.example')

        const reviewed = yield* api({
          ...server,
          route: 'review',
          body: { target: 'installation', document: exportOf([{ key: 'backlog.enabled', value: true }]) },
        })
        assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.body))
        assert.include(JSON.stringify(reviewed.body['preview']), '"key":"backlog.enabled"')
        assert.notInclude(yield* fs.readFileString(`${server.home}/config.json`).pipe(Effect.orElseSucceed(() => '')), 'backlog', 'a review writes nothing')
        const applied = yield* api({ ...server, route: 'apply', body: { planId: reviewed.body['planId'] } })
        assert.strictEqual(applied.status, 200, JSON.stringify(applied.body))
        assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(`${server.home}/config.json`)), { plugins: { builtin: { backlog: { enabled: true } } } })
        const replay = yield* api({ ...server, route: 'apply', body: { planId: reviewed.body['planId'] } })
        assert.strictEqual(replay.status, 404, 'a plan applies once')

        // Drift: the config changes between Review and Apply, so the reviewed diff is no longer what would be written.
        const stale = yield* api({
          ...server,
          route: 'review',
          body: { target: 'installation', document: exportOf([{ key: 'goals.defaultMaxRounds', value: 40 }]) },
        })
        assert.strictEqual(stale.status, 200)
        yield* fs.writeFileString(
          `${server.home}/config.json`,
          JSON.stringify({ plugins: { builtin: { backlog: { enabled: true }, goals: { config: { defaultMaxRounds: 12 } } } } }),
        )
        const drifted = yield* api({ ...server, route: 'apply', body: { planId: stale.body['planId'] } })
        assert.strictEqual(drifted.status, 409, JSON.stringify(drifted.body))
        assert.strictEqual(drifted.body['error'], 'the configuration changed since you reviewed it')
        assert.include(yield* fs.readFileString(`${server.home}/config.json`), '"defaultMaxRounds":12', 'nothing was written')

        const profile = { format: 'maocode.profile', version: 1, name: 'alex', config: { plugins: { builtin: { tracing: { enabled: true } } } } }
        const profileReview = yield* api({ ...server, route: 'review', body: { target: 'profile', document: profile, use: true } })
        assert.strictEqual(profileReview.status, 200, JSON.stringify(profileReview.body))
        const profileApplied = yield* api({ ...server, route: 'apply', body: { planId: profileReview.body['planId'] } })
        assert.strictEqual(profileApplied.status, 200, JSON.stringify(profileApplied.body))
        const written = Schema.decodeUnknownSync(Schema.Struct({ file: Schema.String }))(profileApplied.body['applied'])
        assert.include(yield* fs.readFileString(written.file), '"name": "alex"')
        assert.include(JSON.stringify(profileApplied.body['used']), '"name":"alex"')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )

  // Builds the site when it is missing, then one `mao setup --web` per viewport driven through Chromium.
  it.live(
    'the page walks Check → Preset → Review → Apply → Done and the installation ends up with the choice',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        if (!(yield* fs.exists(path.join(repo, 'docs', 'site', 'dist', 'builder', 'index.html')))) yield* node([`${repo}/docs/src/main.ts`, 'build'])
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          launched => Effect.promise(() => launched.close()),
        )
        for (const each of [
          { name: 'desktop', viewport: { width: 1280, height: 860 }, plugin: 'backlog' },
          { name: 'phone', viewport: { width: 390, height: 844 }, plugin: 'prompt-stash' },
        ] as const) {
          const server = yield* setupWeb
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
})
