import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsList } from '@notrecode/runtime-contracts/exposure'
import { local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Path, Ref, type Scope } from 'effect'
import { exposedManifest } from '../src/exposed/manifest.ts'

// Building a kernel is a few hundred milliseconds of real work on a loaded machine; the assertions are on call counts.
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

describe('exposed manifest refresh', () => {
  live('writes once, skips while the key and generation match, rewrites when the key changes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-manifest-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const calls = yield* Ref.make(0)
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([
          contribute(toolsList).impl({
            name: 'count',
            run: () =>
              Effect.gen(function* () {
                yield* Ref.update(calls, current => current + 1)

                return { tools: [], resources: [] }
              }),
          }),
        ]),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([listing])
        // No manifest yet: one write.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // Same key, same generation: nothing to rebuild.
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // A config edit changes the signature: rebuild once, then skip again.
        yield* fs.writeFileString(path.join(home, 'config.json'), '{}')
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 2)
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))))
    }),
  )

  live('builds a manifest from the serving built-ins without resolving them again', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-manifest-builtins-' })
      const project = path.join(home, 'project')
      yield* fs.makeDirectory(project)
      let resolutions = 0
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([contribute(toolsList).impl({ name: 'list', run: () => Effect.succeed({ tools: [], resources: [] }) })]),
      })
      const runtime = local({
        project,
        pluginLoad: 'off',
        builtins: () => [
          {
            id: 'listing',
            description: 'Manifest catalog fixture',
            enabledByDefault: true,
            resolve: () =>
              Effect.sync(() => {
                resolutions += 1
                return [listing]
              }),
          },
        ],
      })
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* exposedManifest.refresh(kernel)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(resolutions, 1)
      }).pipe(
        Effect.provide(runtime),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))),
      )
    }),
  )

  live('a config write that names no plugin keeps the shipped snapshot as the table: no boot rewrites the stale manifest', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-manifest-config-write-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([contribute(toolsList).impl({ name: 'list', run: () => Effect.succeed({ tools: [], resources: [] }) })]),
      })
      const boots = yield* Ref.make(0)
      const load = exposedManifest.load({
        mode: 'fresh',
        boot: () =>
          Effect.as(
            Ref.update(boots, count => count + 1),
            [],
          ),
      })
      yield* Effect.gen(function* () {
        // The snapshot is a bundle's table only: this run is that bundle.
        yield* Effect.sync(() => {
          globalThis.NOTRE_BUILD_ID = 'config-write-build'
        })
        // A manifest on disk, written by an earlier boot of this build.
        yield* exposedManifest.refresh(yield* makeKernel([listing]))
        // `notre config set server.port 7999`: the key changes, and the snapshot is still a default installation's table.
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ server: { port: 7999 } }))
        const operations = yield* load
        assert.strictEqual(yield* Ref.get(boots), 0, 'nothing boots every built-in to rewrite a list the snapshot already is')
        assert.isTrue(
          operations.some(each => each.operation === 'config.get' && each.builtins !== undefined),
          'the snapshot answers, boot sets included',
        )
        // A write that turns a plugin on changes what the table is: that one still rebuilds it.
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { builtin: { tracing: { enabled: true } } } }))
        yield* load
        assert.strictEqual(yield* Ref.get(boots), 1)
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            globalThis.NOTRE_BUILD_ID = undefined
          }),
        ),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))),
      )
    }),
  )

  live('keys the manifest on the CLI build that wrote it, not on its own source', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-manifest-build-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(home, { recursive: true })
      yield* fs.makeDirectory(project, { recursive: true })
      const calls = yield* Ref.make(0)
      const listing = definePlugin({
        id: 'listing',
        version: '1.0.0',
        operations: [toolsList],
        setup: Effect.succeed([
          contribute(toolsList).impl({
            name: 'count',
            run: () =>
              Effect.gen(function* () {
                yield* Ref.update(calls, current => current + 1)

                return { tools: [], resources: [] }
              }),
          }),
        ]),
      })
      /** Runs `effect` as the build `build`: the key reads the global while the refresh writes and compares. */
      const built = <A, E, R>(build: string | undefined, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => {
              globalThis.NOTRE_BUILD_ID = build
            }),
            effect,
          ),
          Effect.sync(() => {
            globalThis.NOTRE_BUILD_ID = undefined
          }),
        )
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([listing])
        // A source run names no build: one write, then nothing while its key holds.
        yield* exposedManifest.refresh(kernel)
        yield* exposedManifest.refresh(kernel)
        assert.strictEqual(yield* Ref.get(calls), 1)
        // Another build than the one that wrote the manifest is a different key: rebuild once, then skip again.
        yield* built('first-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* built('first-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 2)
        yield* built('second-build', exposedManifest.refresh(kernel))
        assert.strictEqual(yield* Ref.get(calls), 3)
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))))
    }),
  )
})
