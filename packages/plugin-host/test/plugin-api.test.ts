import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { pluginApiRegistry, writePluginApiShims } from '../src/index.ts'

const platform = NodeServices.layer

describe('plugin API shims', () => {
  it.effect('a plugin file next to the shims imports the very instances the process registered', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-plugin-api-' })
        const kernel = { definePlugin: () => 'plugin', Schema: Schema.String }
        const contracts = { toolOf: (id: string) => id }
        const loadKernel = () => Promise.resolve(kernel)
        const loadContracts = () => Promise.resolve(contracts)
        pluginApiRegistry()['@fake/kernel'] = loadKernel
        pluginApiRegistry()['@fake/kernel/contracts'] = loadContracts

        yield* writePluginApiShims({
          directory,
          modules: [
            { specifier: '@fake/kernel', load: loadKernel },
            { specifier: '@fake/kernel/contracts', load: loadContracts },
          ],
        })
        yield* fs.writeFileString(
          path.join(directory, 'plugin.mjs'),
          "import { definePlugin } from '@fake/kernel'\nimport { toolOf } from '@fake/kernel/contracts'\nexport const made = definePlugin()\nexport const tool = toolOf('greet.say')\n",
        )
        const url = (yield* path.toFileUrl(path.join(directory, 'plugin.mjs'))).href

        const module: { readonly made: unknown; readonly tool: unknown } = yield* Effect.promise(() => import(/* @vite-ignore */ `${url}?v=1`))
        // Identity, not equality: a second copy of the kernel would answer an equal value and still break Context.
        assert.strictEqual(module.made, 'plugin')
        assert.strictEqual(module.tool, 'greet.say')
        assert.strictEqual(yield* fs.readFileString(path.join(directory, 'node_modules', '.gitignore')), '*\n')
        const manifest = JSON.parse(yield* fs.readFileString(path.join(directory, 'node_modules', '@fake', 'kernel', 'package.json')))
        assert.deepStrictEqual(manifest.exports, { '.': './index.mjs', './contracts': './contracts.mjs' })
        assert.isTrue(manifest.notrecodePluginApi)
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('a shim exports only the names `export const` can bind', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-plugin-api-names-' })

        yield* writePluginApiShims({
          directory,
          modules: [{ specifier: '@fake/names', load: () => Promise.resolve({ fine: 1, class: 2, await: 3, default: 4, 'not-a-name': 5 }) }],
        })

        const shim = yield* fs.readFileString(path.join(directory, 'node_modules', '@fake', 'names', 'index.mjs'))
        assert.include(shim, 'export const fine = api["fine"]')
        assert.notInclude(shim, 'export const class')
        assert.notInclude(shim, 'export const await')
        assert.notInclude(shim, 'export default')
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('a package the user installed there is never overwritten', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-plugin-api-own-' })
        const own = path.join(directory, 'node_modules', '@fake', 'kernel')
        yield* fs.makeDirectory(own, { recursive: true })
        yield* fs.writeFileString(path.join(own, 'package.json'), '{"name":"@fake/kernel","main":"their-own.js"}\n')

        yield* writePluginApiShims({ directory, modules: [{ specifier: '@fake/kernel', load: () => Promise.resolve({ definePlugin: 1 }) }] })

        assert.strictEqual(yield* fs.readFileString(path.join(own, 'package.json')), '{"name":"@fake/kernel","main":"their-own.js"}\n')
        assert.isFalse(yield* fs.exists(path.join(own, 'index.mjs')), 'notrecode wrote over a dependency the user installed')
      }),
    ).pipe(Effect.provide(platform)),
  )
})
