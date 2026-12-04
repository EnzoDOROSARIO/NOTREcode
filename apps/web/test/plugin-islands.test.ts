import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { createRegistry } from '@maocode/docklayout'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { renderPluginIslands } from '../../../tooling/plugin-islands/generate.ts'
import { pluginIsland } from '../src/web/shell/plugin-island.ts'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'
import hello from './fixtures/plugin-island/hello.ts'
import panels from './fixtures/plugin-island/plugin.ts'

const base = definePlugin({
  id: 'layout',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const fixtureModule = '@fixture/panels/ui/hello'

describe('plugin islands', () => {
  it.effect('loads a fixture plugin’s island by panel id only when requested', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([base, panels])
      const entries = yield* kernel.invoke(uiContributions, {})
      const registry = createRegistry<ShellBodyRequirements>()
      let imports = 0
      const loaders = {
        [fixtureModule]: () => {
          imports++
          return import('./fixtures/plugin-island/hello.ts')
        },
      }
      const dispose = PluginUi.registerContributions({
        registry,
        entries,
        builtins: {},
        invoke: kernel.invoke,
        island: entry => pluginIsland({ entry, loaders, registry }),
      })
      assert.equal(registry.kind('hello')?.title, 'Hello')
      assert.equal(imports, 0)
      const body = yield* Effect.promise(() => registry.load('hello'))
      assert.isDefined(body)
      assert.strictEqual(body?.component, hello.component, 'the island is the body the layout draws')
      assert.equal(yield* Effect.promise(() => registry.load('hello')), body)
      assert.equal(imports, 1)
      assert.equal(yield* Effect.promise(() => registry.load('missing')), undefined)
      dispose()
      assert.isUndefined(registry.kind('hello'))
      assert.isUndefined(registry.loaded('hello'))
    }),
  )

  it('wraps a slot item’s island so a refused read hides it, and leaves a panel’s island as the plugin bundled it', async () => {
    const registry = createRegistry<ShellBodyRequirements>()
    const loaders = { [fixtureModule]: () => import('./fixtures/plugin-island/hello.ts') }
    assert.strictEqual(await pluginIsland({ entry: { id: 'hello', module: fixtureModule }, loaders, registry }), hello)
    const item = await pluginIsland({ entry: { id: 'hello', module: fixtureModule, slot: 'thread.composer.dock' }, loaders, registry })
    assert.notStrictEqual(item.component, hello.component, 'a slot item’s island reads its data through the wrapper')
  })

  it('names the missing module and how to recover', async () => {
    const registry = createRegistry<ShellBodyRequirements>()
    await expect(pluginIsland({ entry: { id: 'hello', module: fixtureModule }, loaders: {}, registry })).rejects.toThrow(
      /@fixture\/panels\/ui\/hello.*rebuild/i,
    )
  })

  it.effect('commits a fresh import table and collects only literal UI exports', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* path.fromFileUrl(new URL('../../../', import.meta.url))
      const current = yield* fs.readFileString(path.join(root, 'apps/web/src/web/plugin-islands.gen.ts'))
      assert.equal(current, yield* renderPluginIslands(root))
      const scratch = yield* fs.makeTempDirectoryScoped()
      const plugin = path.join(scratch, 'plugins/panels')
      yield* fs.makeDirectory(plugin, { recursive: true })
      yield* fs.copyFile(path.join(root, 'apps/web/test/fixtures/plugin-island/package.json'), path.join(plugin, 'package.json'))
      const rendered = yield* renderPluginIslands(scratch)
      assert.include(rendered, `'${fixtureModule}': () => import('${fixtureModule}')`)
      assert.notInclude(rendered, '@fixture/panels/contracts')
      yield* fs.writeFileString(
        path.join(plugin, 'package.json'),
        JSON.stringify({ name: '@fixture/panels', exports: { './ui': './hello.ts', './ui/*': './*.ts', './ui/unused': null } }),
      )
      const unsupported = yield* renderPluginIslands(scratch)
      assert.notInclude(unsupported, '@fixture/panels/ui/')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
