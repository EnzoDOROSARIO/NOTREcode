import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsInstall } from '../src/contracts.ts'
import { allowUnenforcedNetwork, scratch, session, writeGreeter } from './harness.ts'

/**
 * `plugins/plugin-manager/README.md` Open 2: "npm sources are implemented but not covered by a test (they need a
 * registry)". They need one to *resolve a published name*; `npm pack` also packs a directory, so the fetch path (pack,
 * decode `npm pack --json`, extract with tar, read the manifest, install, serve live) is testable offline. Resolution
 * against a real registry stays the periodic `plugin-manager/registry` check.
 */

const greet = (name: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded('greet.say', { name }))
const invoke = <A, E>(use: (kernel: typeof Kernel.Service) => Effect.Effect<A, E>) => Effect.flatMap(Effect.service(Kernel), use)

describe('plugin manager, npm sources', () => {
  it.live(
    'installs a package directory through `npm pack` and `tar`, serves it live, and records the version it packed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* allowUnenforcedNetwork(dirs.home)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const packageDirectory = path.join(dirs.sources, 'greeter-package')
        yield* writeGreeter({ directory: packageDirectory })
        // A readable npm manifest next to the plugin manifest: what `npm pack` names the tarball after.
        yield* fs.writeFileString(
          path.join(packageDirectory, 'package.json'),
          JSON.stringify({ name: 'notrecode-greeter', version: '1.0.0', notrecode: { id: 'greeter', entry: 'src/greeter.ts' } }, null, 2),
        )

        const installed = yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const result = yield* invoke(kernel => kernel.invoke(pluginsInstall, { source: `npm:${packageDirectory}` }))
            assert.strictEqual(yield* greet('ada'), 'hello ada')

            return result
          }),
        })
        assert.deepStrictEqual(installed.lock.source, { _tag: 'Npm', spec: packageDirectory })
        assert.deepStrictEqual(installed.lock.resolved, { version: '1.0.0' })

        // The lock holds the version `npm pack` reported, and the installed files are the unpacked package.
        const lock = JSON.parse(yield* fs.readFileString(path.join(dirs.home, 'plugins.lock.json')))
        assert.strictEqual(lock.plugins.greeter.resolved.version, '1.0.0')
        assert.isTrue(
          yield* fs.exists(path.join(dirs.home, 'plugins', 'greeter', 'greeter.plugin.ts')),
          'the installed plugin has its shim, next to the content-addressed copy of the package',
        )

        // A second installation of the same package writes the same lock entry.
        const elsewhere = path.join(dirs.root, 'home-2')
        yield* allowUnenforcedNetwork(elsewhere)
        const again = yield* session({
          home: elsewhere,
          use: invoke(kernel => kernel.invoke(pluginsInstall, { source: `npm:${packageDirectory}` })),
        })
        assert.deepStrictEqual(again.lock, installed.lock)
      }).pipe(Effect.provide(NodeServices.layer)),
    // Spawns npm and tar, unpacks a tarball and boots two runtimes.
    60_000,
  )
})
