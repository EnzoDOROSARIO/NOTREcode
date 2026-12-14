import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { makeNodeHttpServer } from '@notrecode/transport'
import type { Page } from '@playwright/test'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The default registry's first release, end to end and without the network: the plugin-author guide's Scratchpad
 * (`docs/guide/hello-panel`) is copied into a local git repository, a mirror of the registry entry is served on a local
 * port with `source: file://…#<commit>` and `path: plugins/scratchpad` (document version 2), and Discover installs it
 * the way a fresh installation would install it from the published registry. Desktop 1280 and phone 390; screenshots
 * with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const openDiscover = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Discover')
    yield* Effect.promise(() => page.locator('#palette-list [role="option"]', { hasText: 'Open Discover' }).first().click())
  })

const asked = Schema.Struct({ server: Schema.String, token: Schema.String })

const door = (page: Page) =>
  Effect.gen(function* () {
    const askedFor = yield* Effect.promise(async () => ({
      server: await page.locator('meta[name="notrecode-server"]').getAttribute('content'),
      token: await page.locator('meta[name="notrecode-token"]').getAttribute('content'),
    }))
    const { server, token } = yield* Schema.decodeUnknownEffect(asked)(askedFor)

    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

const copyTree = (from: string, to: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = yield* fs.readDirectory(from, { recursive: true })
    yield* fs.makeDirectory(to, { recursive: true })
    for (const entry of entries) {
      const source = path.join(from, entry)
      const target = path.join(to, entry)
      const info = yield* fs.stat(source)
      if (info.type === 'Directory') {
        yield* fs.makeDirectory(target, { recursive: true })
        continue
      }
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.copyFile(source, target)
    }
  })

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('git', args, { cwd, extendEnv: true, stdin: 'ignore' }))
    const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.decodeText(handle.stdout).pipe(Stream.mkString)], { concurrency: 'unbounded' })
    if (Number(code) !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} exited ${code}`))

    return stdout.trim()
  }).pipe(Effect.scoped)

/** A repository holding the guide's plugin in `plugins/scratchpad`, and a mirror of the registry entry that points at it. */
const mirror = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-registry-mirror-' })
  const repository = path.join(root, 'monorepo')
  const plugin = path.join(repository, 'plugins', 'scratchpad')
  yield* copyTree(path.resolve(import.meta.dirname, '..', '..', '..', 'docs', 'guide', 'hello-panel'), plugin)
  yield* git(repository, ['init', '--quiet', '--initial-branch=main'])
  yield* git(repository, ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', 'add', '.'])
  yield* git(repository, ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', 'commit', '--quiet', '-m', 'scratchpad 1.0.0'])
  const commit = yield* git(repository, ['rev-parse', 'HEAD'])

  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const entry = {
    id: 'scratchpad',
    name: 'Scratchpad',
    description: 'A Scratchpad panel and a status bar item, from prebuilt modules in ui/.',
    pitch: 'Open as many Scratchpad panels as you like; each keeps its own text.',
    source: `file://${repository}#${commit}`,
    version: '1.0.0',
    path: 'plugins/scratchpad',
    tags: ['ui'],
  }
  yield* server.serve(
    Effect.map(HttpServerRequest.HttpServerRequest, request =>
      request.url === '/notrecode.catalog.json'
        ? HttpServerResponse.text(JSON.stringify({ version: 2, plugins: [entry] }), { contentType: 'application/json' })
        : HttpServerResponse.text('not found', { status: 404 }),
    ),
  )

  return { url: `${HttpServer.formatAddress(server.address)}/notrecode.catalog.json`, commit }
})

describe('web: the registry seeds its first plugin', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'installs the Scratchpad from a local mirror of the registry, at 1280 and at 390 px',
      () =>
        Effect.gen(function* () {
          const seeded = yield* mirror
          const { paths, open, pageErrors } = yield* openSession('[]')
          let configured = false
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-seed-${viewport.name}-${name}.png`)
            if (!configured) {
              const call = yield* door(page)
              yield* call('plugins.configure', { id: 'plugin-manager', config: { catalog: { sources: [{ url: seeded.url, name: 'seed' }] } } })
              configured = true
            }
            yield* openDiscover(page)
            yield* seeVisible(page, '#discover-plugins', 15_000)
            yield* seeVisible(page, '#discover-plugins li[data-plugin="scratchpad"]', 15_000)
            yield* shoot('01-card')
            // One installation: the first viewport installs it, the second finds it enabled.
            if (viewport.name === 'desktop') yield* Effect.promise(() => page.locator('[data-install="scratchpad"]').click())
            // The install writes the lockfile, loads the plugin and reads the catalog again: the card becomes a switch.
            yield* seeVisible(page, '#discover-plugins li[data-plugin="scratchpad"][data-state="enabled"]', 30_000)
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
            assert.isAtMost(overflow, 0, `Discover does not scroll sideways (${overflow} px over)`)
            yield* shoot('02-installed')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      180_000,
    )
  })
})
