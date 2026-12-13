import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Lockfile, packsInstall, packsPreview, packsRemove } from '../src/contracts.ts'
import { Sources } from '../src/sources.ts'
import { scratch, session } from './harness.ts'

/**
 * `plugins/plugin-manager/README.md` Open 6 and VISION 15.4: "remote marketplaces are untested end to end". A
 * marketplace is a pack document that lists where each plugin comes from, so both deliveries are read as one: a bare
 * git repository over `file://` holding the index and its plugin at a tag, and an npm registry on a loopback socket
 * (packuments and tarballs from `npm pack` of a fixture). No internet: the only addresses reached are this test's own.
 *
 * The git half pins the plugin to the tag `v1`, while the branch head holds 2.0.0: a fetch that ignored the requested
 * ref would install the newer plugin, which is what the version assertions catch.
 */

const fixtures = (path: Path.Path) => path.join(import.meta.dirname, 'fixtures', 'marketplace-remote')

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

/** `npm pack` of a fixture directory: the tarball an npm registry serves, and what the manager itself runs. */
const npmPack = (options: { readonly directory: string; readonly stage: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const printed = yield* Sources.runCommand({
      command: 'npm',
      args: ['pack', options.directory, '--json', '--pack-destination', options.stage],
      cwd: options.stage,
      hint: 'npm is required for this test',
    })
    const packed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.Struct({ filename: Schema.String }))))(printed).pipe(
      Effect.orDie,
    )
    const first = packed[0]
    if (first === undefined) return yield* Effect.die(new Error(`npm pack printed no tarball for ${options.directory}`))

    return path.join(options.stage, first.filename)
  })

/**
 * Copies a fixture folder, so a test can commit or pack it without writing to the checked-in files. A `.tmpl` suffix is
 * dropped: a plugin module nothing imports is a template (as `test/fixtures/private-dep` does), so the unused-code gate
 * does not read it as a dead file.
 */
const copyFixture = (options: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = yield* fs.readDirectory(options.from, { recursive: true })
    yield* Effect.forEach(
      entries,
      entry =>
        Effect.gen(function* () {
          const source = path.join(options.from, entry)
          const target = path.join(options.to, entry.endsWith('.tmpl') ? entry.slice(0, -'.tmpl'.length) : entry)
          if ((yield* fs.stat(source)).type === 'Directory') return yield* fs.makeDirectory(target, { recursive: true })
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.writeFile(target, yield* fs.readFile(source))
        }),
      { concurrency: 4, discard: true },
    )
  })

/** One package an npm registry serves: its packument plus the tarball `npm pack` wrote for it. */
interface Package {
  readonly name: string
  readonly version: string
  readonly tarball: Uint8Array
}

/**
 * An npm registry on a loopback socket, started by the test: `GET /<name>` answers the packument, `GET
 * /<name>/-/<name>-<version>.tgz` the tarball. The manager's `npm pack` reaches it through `npm_config_registry`, so the
 * whole install is offline. Nothing is mocked: npm speaks HTTP to a real server.
 */
const registry = (packages: ReadonlyArray<Package>) =>
  Effect.gen(function* () {
    const byName = new Map(packages.map(each => [each.name, each]))
    // Known once the socket is bound: the packuments answer with it, and a request only arrives after that.
    let origin = ''
    const context = yield* Layer.build(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer))
    const address = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest

          const url = request.url
          const served = [...byName.values()].find(each => url === `/${each.name}/-/${each.name}-${each.version}.tgz`)
          if (served !== undefined) return HttpServerResponse.uint8Array(served.tarball, { contentType: 'application/octet-stream' })
          const packument = byName.get(url.slice(1))
          if (packument === undefined) return HttpServerResponse.text(`${url} is not published here`, { status: 404 })
          return HttpServerResponse.jsonUnsafe({
            _id: packument.name,
            name: packument.name,
            'dist-tags': { latest: packument.version },
            versions: {
              [packument.version]: {
                name: packument.name,
                version: packument.version,
                dist: { tarball: `${origin}/${packument.name}/-/${packument.name}-${packument.version}.tgz` },
              },
            },
          })
        }),
      )
      return yield* HttpServer.addressFormattedWith(value => Effect.succeed(value))
    }).pipe(Effect.provideContext(context))

    origin = address.startsWith('http') ? address : `http://${address}`
    return { origin }
  })

/**
 * Points npm at `origin` for as long as `use` runs, with its cache inside the scratch directory: the spawned `npm pack`
 * inherits this environment, so no request leaves the machine and nothing is written to the user's cache.
 */
const withNpmEnvironment = <A, E, R>(options: { readonly origin: string; readonly cache: string }, use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const names = ['npm_config_registry', 'npm_config_cache']
    const saved = new Map(names.map(name => [name, globalThis.process.env[name]]))
    yield* Effect.sync(() => {
      globalThis.process.env['npm_config_registry'] = options.origin
      globalThis.process.env['npm_config_cache'] = options.cache
    })
    return yield* use.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          for (const [name, value] of saved) {
            if (value === undefined) delete globalThis.process.env[name]
            else globalThis.process.env[name] = value
          }
        }),
      ),
    )
  })

const invoke = <A, E>(use: (kernel: typeof Kernel.Service) => Effect.Effect<A, E>) => Effect.flatMap(Effect.service(Kernel), use)
const greet = (name: string) => invoke(kernel => kernel.invokeEncoded('greet.say', { name }))
/** The operation is unregistered, so a call names it as unknown: what removing the plugin that served it leaves. */
const gone = (operationId: string) =>
  Effect.gen(function* () {
    const error = yield* invoke(kernel => Effect.flip(kernel.invokeEncoded(operationId, {})))
    if (error._tag !== 'ResolutionError') return yield* Effect.die(new Error(`${operationId} failed with ${error._tag}, not a resolution error`))
    assert.strictEqual(error.kind, 'UnknownOperation', `${operationId} serves nothing once its plugin is removed`)
  })
const lockOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return Schema.decodeUnknownSync(Lockfile)(JSON.parse(yield* fs.readFileString(path.join(home, 'plugins.lock.json'))))
  })

describe('plugin manager, remote marketplaces', () => {
  it.live(
    'installs a plugin from a marketplace index in a bare git repository over file://, serves its operation and removes it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const work = path.join(dirs.sources, 'market')
        const bare = path.join(dirs.sources, 'market.git')
        // The index is the pack document at the repository root: it names the plugin by this repository's URL and tag.
        const index = (yield* fs.readFileString(path.join(fixtures(path), 'git-index', 'notrecode.pack.json.tmpl'))).replaceAll('{{MARKET}}', `file://${bare}`)
        yield* copyFixture({ from: path.join(fixtures(path), 'greeter'), to: path.join(work, 'plugin') })
        yield* fs.writeFileString(path.join(work, 'notrecode.pack.json'), index)
        yield* git(work, 'init', '--quiet', '--initial-branch=main')
        yield* git(work, 'add', '.')
        yield* git(work, 'commit', '--quiet', '-m', 'v1')
        yield* git(work, 'tag', 'v1')
        const tagged = yield* git(work, 'rev-parse', 'HEAD')
        // The branch moves on to 2.0.0 without touching the index: fetching the branch instead of the tag installs this.
        yield* copyFixture({ from: path.join(fixtures(path), 'greeter-v2'), to: path.join(work, 'plugin') })
        yield* git(work, 'commit', '--quiet', '-am', 'v2')
        yield* git(dirs.sources, 'clone', '--quiet', '--bare', work, bare)

        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const plan = yield* kernel.invoke(packsPreview, { source: `git+file://${bare}#main` })
            assert.strictEqual(plan.pack, 'remote-market')
            assert.strictEqual(plan.origin, 'notrecode', 'the index is a notrecode pack, not a Claude Code marketplace')
            assert.strictEqual(plan.source, `file://${bare}#main`, 'the plan says which repository and ref it read')
            assert.deepStrictEqual(
              plan.items.map(item => `${item.action} ${item.kind} ${item.id}`),
              ['add plugin greeter'],
            )

            const installed = yield* kernel.invoke(packsInstall, { source: `git+file://${bare}#main`, confirm: true })
            assert.deepStrictEqual(installed.installed, ['greeter'])
            assert.strictEqual(yield* greet('ada'), 'hello ada', "the tag's 1.0.0 is what the index pins, not the branch head's 2.0.0")

            const lock = yield* lockOf(dirs.home)
            assert.deepStrictEqual(lock.plugins['greeter']?.resolved, { commit: tagged })
            assert.strictEqual(lock.plugins['greeter']?.version, '1.0.0')
            assert.deepStrictEqual(lock.plugins['greeter']?.source, { _tag: 'Git', url: `file://${bare}`, ref: 'v1', path: 'plugin' })

            const removed = yield* kernel.invoke(packsRemove, { name: 'remote-market', confirm: true })
            assert.deepStrictEqual(
              removed.items.map(item => `${item.kind} ${item.id} ${item.outcome}`),
              ['plugin greeter removed'],
            )
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'greeter')), 'the plugin files are gone')
            assert.deepStrictEqual((yield* lockOf(dirs.home)).plugins, {})
            yield* gone('greet.say')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    // Spawns git four times and npm twice, and boots one runtime.
    60_000,
  )

  it.live(
    'installs a plugin from a marketplace published to an npm registry, serves its operation and removes it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const stage = path.join(dirs.sources, 'packed')
        yield* fs.makeDirectory(stage, { recursive: true })
        // The tarballs an npm registry would serve: `npm pack` of the two fixture packages, copied first so the template
        // plugin module becomes the file a package ships, then read back as bytes.
        const publish = (name: string, fixture: string) =>
          Effect.gen(function* () {
            const directory = path.join(dirs.sources, fixture)
            yield* copyFixture({ from: path.join(fixtures(path), fixture), to: directory })
            const written = yield* npmPack({ directory, stage })

            return { name, version: '1.0.0', tarball: yield* fs.readFile(written) }
          })
        const published = [yield* publish('notrecode-remote-market', 'npm-market'), yield* publish('notrecode-greeter', 'npm-plugin')]
        const served = yield* registry(published)

        yield* withNpmEnvironment(
          { origin: served.origin, cache: path.join(dirs.sources, 'npm-cache') },
          session({
            home: dirs.home,
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const plan = yield* kernel.invoke(packsPreview, { source: 'npm:notrecode-remote-market' })
              assert.strictEqual(plan.pack, 'registry-market')
              assert.strictEqual(plan.source, 'npm:notrecode-remote-market', 'the plan says which registry package it read')
              assert.deepStrictEqual(
                plan.items.map(item => `${item.action} ${item.kind} ${item.id}`),
                ['add plugin greeter'],
              )

              const installed = yield* kernel.invoke(packsInstall, { source: 'npm:notrecode-remote-market', confirm: true })
              assert.deepStrictEqual(installed.installed, ['greeter'])
              assert.strictEqual(yield* greet('ada'), 'hello from the registry, ada')

              const lock = yield* lockOf(dirs.home)
              assert.deepStrictEqual(lock.plugins['greeter']?.source, { _tag: 'Npm', spec: 'notrecode-greeter' })
              assert.deepStrictEqual(lock.plugins['greeter']?.resolved, { version: '1.0.0' })
              assert.deepStrictEqual(lock.plugins['greeter']?.version, '1.0.0')

              const removed = yield* kernel.invoke(packsRemove, { name: 'registry-market', confirm: true })
              assert.deepStrictEqual(
                removed.items.map(item => `${item.kind} ${item.id} ${item.outcome}`),
                ['plugin greeter removed'],
              )
              assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'greeter')))
              assert.deepStrictEqual((yield* lockOf(dirs.home)).plugins, {})
              yield* gone('greet.say')
            }),
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Spawns npm four times (two fixture packs, two installs) against a loopback registry, and boots one runtime.
    60_000,
  )
})
