import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { uiContributions, uiModule } from '@maocode/docklayout/contracts'
import { PluginUi } from '@maocode/docklayout/sources'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from 'effect'
import { pluginEffectUi } from '../../../../apps/web/src/web/effect-ui/plugin-module.ts'
import scratchpad from '../src/plugin.ts'

/**
 * The guide's worked UI example on the plugin UI API v2 (`plans/work/effect-ui-module-v2.md`): both of its sources
 * declare `version: 2`, so the page hands each body Effect UI's namespaces and mounts the island it answers with — one
 * per open instance of the panel kind, one in the slot for the status item. The bodies are read over `ui.module` from
 * the example's own `ui/` folder, the same channel the page uses, and loaded through the page's registry, so a guide
 * that stops being a v2 module fails here rather than only in its prose.
 *
 * A body that answered a Foldkit `hosted` body instead is refused by the loader, so reaching the host call is what
 * proves the v2 shape; drawing them is the browser's job (`apps/web/test/workbench.system.test.ts`). Mounting them here
 * would need happy-dom, and this package does not depend on it.
 */

describe('the guide’s scratchpad plugin on the plugin UI API v2', () => {
  it.live(
    'declares both bodies version 2, serves them, and the page hosts each one as an Effect UI island',
    () => {
      const hosted: Array<Parameters<typeof pluginEffectUi.host>[0]> = []
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-hello-panel-v2-' })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const entries = yield* kernel.invoke(uiContributions, {})
          assert.deepStrictEqual(
            entries.filter(entry => entry.plugin === 'scratchpad').map(entry => [entry.id, entry.source]),
            [
              ['scratchpad.note', { _tag: 'Module', path: 'ui/note.js', version: 2 }],
              ['scratchpad.status', { _tag: 'Module', path: 'ui/status.js', version: 2 }],
            ],
            'both bodies are declared version 2, so the page hands them Effect UI',
          )
          for (const path of ['ui/note.js', 'ui/status.js']) {
            const served = yield* kernel.invoke(uiModule, { plugin: 'scratchpad', path })
            assert.include(served.source, 'export default api')
          }

          // What the web shell does with them (apps/web/src/web/plugin-ui.ts), without the browser.
          const registry = createRegistry()
          PluginUi.registerContributions({
            registry,
            entries,
            builtins: {},
            invoke: (operation, input) => kernel.invoke(operation, input),
            effectUi: { load: pluginEffectUi.load, host: options => (hosted.push(options), pluginEffectUi.host(options)) },
          })
          const load = (key: string) => Effect.promise(() => registry.load(key))

          // The panel kind: the layout keeps one body per entry and opens as many instances as the user asks for, each
          // drawing its own island from the same component.
          assert.isDefined(yield* load('scratchpad.note'), 'the panel kind loads as a body the layout keeps')
          // The slot item: an island wherever the shell places `statusbar.items`.
          assert.isDefined(yield* load(slotItemKey({ slot: 'statusbar.items', id: 'scratchpad.status' })), 'the slot item loads as a body the layout keeps')
          assert.deepStrictEqual(
            hosted.map(options => [options.id, options.panel]),
            [
              ['scratchpad.note', true],
              ['scratchpad.status', false],
            ],
            'the page hosts the panel island and the slot island',
          )
          // Each island is an Effect UI component with its events schema, which is exactly what the page mounts: the
          // loader refuses a module that answers a Foldkit body, so reaching this point is the v2 shape.
          for (const options of hosted) {
            assert.strictEqual(typeof options.island.component, 'function', `${options.id} draws a component`)
            assert.isTrue(Schema.isSchema(options.island.events), `${options.id} carries its events schema`)
          }
        }).pipe(
          Effect.provide(
            local({ project: null, pluginLoad: 'off', plugins: [scratchpad] }).pipe(
              Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
    },
    // A runtime boot with every built-in (SQLite migrations included): seconds on a loaded machine.
    30_000,
  )
})
