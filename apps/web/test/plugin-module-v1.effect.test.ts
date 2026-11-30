// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contributeUi, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { type PluginEffectUi, PluginUi } from '@maocode/docklayout/sources'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import type { IslandParams } from '@maocode/web-plugin'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { pluginEffectUi } from '../src/web/effect-ui/plugin-module.ts'

/**
 * The v1 plugin UI API is gone (AGENTS.md, "Pre-release"): a `Module` that does not declare `version: 2` is refused when
 * it loads, with the plugin, the module and the fix in the user's words, before the page reads the file or loads any UI
 * framework for it.
 */

/** A v1-only module, as a third-party plugin built before the plugin UI API v2 wrote it. */
const legacyModule = `export default api => {
  const State = api.Schema.Struct({ count: api.Schema.Number })
  const Message = api.defineMessageUnion({ Pressed: {} })
  return api.hosted({ State, Message, Input: api.Schema.Struct({}), init: () => ({ count: 0 }), update: state => ({ model: state }), render: () => null })
}
`

const services = Layer.provideMerge(temporaryDatabase('plugin-module-v1.db'), NodeServices.layer)

describe('a module on the removed v1 plugin UI API', () => {
  it.effect('is refused when it loads, naming the plugin, the module and the move to version 2', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'legacy.js'), legacyModule)
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.legacy', title: 'Legacy', source: { _tag: 'Module', path: 'ui/legacy.js' } },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.future', title: 'Future', source: { _tag: 'Module', path: 'ui/legacy.js', version: 3 } },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([layoutPlugin({ uiRoots: { graph: root } }), graph])
      const entries = yield* kernel.invoke(uiContributions, {})
      const registry = createRegistry<IslandParams>()
      let loads = 0
      const effectUi: PluginEffectUi = {
        load: () => {
          loads++
          return pluginEffectUi.load()
        },
      }
      let reads = 0
      const invoke: typeof kernel.invoke = (operation, input) => {
        if (operation.id === 'ui.module') reads++
        return kernel.invoke(operation, input)
      }
      PluginUi.registerContributions({ registry, entries, builtins: {}, invoke, effectUi })

      for (const [key, module] of [
        ['graph.legacy', 'graph/ui/legacy.js'],
        ['graph.future', 'graph/ui/legacy.js'],
      ] as const) {
        const refusal = yield* Effect.promise(() =>
          registry.load(key).then(
            () => undefined,
            (error: unknown) => error,
          ),
        )
        assert.include(String(refusal), `${module} uses the removed v1 plugin UI API`)
        assert.include(String(refusal), "plugin graph's UI")
        assert.include(String(refusal), 'version: 2')
        assert.include(String(refusal), '{ component, events }')
        assert.include(String(refusal), 'docs/guide/plugin-author.md')
      }
      assert.strictEqual(reads, 0, 'the page never reads a module it refuses')
      assert.strictEqual(loads, 0, 'no UI framework loads for a refused module')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
