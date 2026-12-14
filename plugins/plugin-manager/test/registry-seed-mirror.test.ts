import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import * as Digest from 'effect/crypto/Digest'
import { uiModule } from '@notrecode/runtime-contracts/ui'
import { pluginsCatalog, pluginsInstall } from '../src/contracts.ts'
import { Store } from '../src/store.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime (SQLite, built-ins, the plugin host) and installs from a local repository: seconds.
const boots = 30_000

/** Every file under `from` copied to `to`, the way an install copies a plugin's tree. */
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

/** The content hash a release publishes: the same tree hash `plugins.install` verifies. */
const integrityOf = (root: string) =>
  Effect.gen(function* () {
    const digest = yield* Layer.build(Digest.layerWebCrypto)

    return yield* Store.contentHash(root).pipe(Effect.provideContext(digest))
  })

/**
 * The default registry's first release, proved without a web session: a local mirror of the registry (version 2, a
 * `github:`-shaped source rewritten to a local repository, the plugin in a subdirectory, its published hash) is read by
 * `plugins.catalog`, and the entry's own source, path and integrity install it through `plugins.install` — the
 * operations Discover calls — and serve its UI.
 */
describe('the registry seed on a local mirror', () => {
  it.live(
    'lists the seeded release, installs it from its path and hash, serves its UI, and refuses a tree with other bytes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const repository = path.join(dirs.root, 'mirror', 'monorepo')
        const plugin = path.join(repository, 'plugins', 'scratchpad')
        yield* copyTree(path.resolve(import.meta.dirname, '..', '..', '..', 'docs', 'guide', 'hello-panel'), plugin)
        yield* git(repository, ['init', '--quiet', '--initial-branch=main'])
        yield* git(repository, ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', 'add', '.'])
        yield* git(repository, ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', 'commit', '--quiet', '-m', 'scratchpad 1.0.0'])
        const commit = yield* git(repository, ['rev-parse', 'HEAD'])
        const integrity = yield* integrityOf(plugin)

        const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
        const entry = {
          id: 'scratchpad',
          name: 'Scratchpad',
          description: 'A Scratchpad panel and a status bar item, from prebuilt modules in ui/.',
          source: `file://${repository}#${commit}`,
          version: '1.0.0',
          path: 'plugins/scratchpad',
          integrity,
        }
        yield* server.serve(
          Effect.map(HttpServerRequest.HttpServerRequest, request =>
            request.url === '/notrecode.catalog.json'
              ? HttpServerResponse.text(JSON.stringify({ version: 2, plugins: [entry] }), { contentType: 'application/json' })
              : HttpServerResponse.text('not found', { status: 404 }),
          ),
        )
        const url = `${HttpServer.formatAddress(server.address)}/notrecode.catalog.json`
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { sources: [{ url, name: 'mirror' }] } } } } } }),
        )

        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const catalog = yield* kernel.invoke(pluginsCatalog, { refresh: true })
            const release = catalog.entries.find(candidate => candidate.id === 'scratchpad')
            assert.isDefined(release)
            assert.deepInclude(release, { listedBy: 'mirror', path: 'plugins/scratchpad', integrity, version: '1.0.0' })

            // The entry's own three fields are what Discover passes on: source, path, published hash.
            const installed = yield* kernel.invoke(pluginsInstall, {
              source: release?.install ?? '',
              path: release?.path ?? '',
              expectedIntegrity: release?.integrity ?? '',
              grant: [],
            })
            assert.strictEqual(installed.id, 'scratchpad')
            assert.include(installed.generation.added, 'scratchpad')
            const served = yield* kernel.invoke(uiModule, { plugin: 'scratchpad', path: 'ui/status.js' })
            assert.include(served.source, 'scratchpad')

            // A registry that published other bytes is refused before the install changes anything.
            const refused = yield* Effect.flip(
              kernel.invoke(pluginsInstall, {
                source: release?.install ?? '',
                path: release?.path ?? '',
                expectedIntegrity: `sha256-${'0'.repeat(64)}`,
                grant: [],
              }),
            )
            assert.include(refused.message, 'but the registry published')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
