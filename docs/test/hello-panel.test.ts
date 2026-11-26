import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { uiContributions, uiModule } from '@maocode/docklayout/contracts'
import { PluginUi } from '@maocode/docklayout/sources'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path } from 'effect'
import scratchpad from '../guide/hello-panel/src/plugin.ts'

const scratchHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(import.meta.dirname, '..', '.runtime', `panel-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  yield* fs.makeDirectory(root, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  return root
})

describe('the guide’s scratchpad plugin: UI with no web app change', () => {
  it.live(
    'declares a panel kind and a slot item, serves its own ui/ modules, and each Scratchpad instance keeps its own text',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const entries = yield* kernel.invoke(uiContributions, {})
          assert.deepStrictEqual(
            entries.filter(entry => entry.plugin === 'scratchpad').map(entry => entry.id),
            ['scratchpad.note', 'scratchpad.status'],
          )
          const served = yield* kernel.invoke(uiModule, { plugin: 'scratchpad', path: 'ui/note.js' })
          assert.include(served.source, 'export default api')
          const refused = yield* Effect.flip(kernel.invoke(uiModule, { plugin: 'scratchpad', path: 'src/plugin.ts' }))
          assert.strictEqual(refused._tag, 'UiModuleUnavailable')

          // What the web shell does with them (apps/web/src/web/plugin-ui.ts), without the browser.
          const registry = createRegistry()
          PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: (operation, input) => kernel.invoke(operation, input) })
          assert.strictEqual(registry.kind('scratchpad.note')?.title, 'Scratchpad')
          const note = yield* Effect.promise(() => registry.load('scratchpad.note'))
          assert.isDefined(note)
          const first = Option.getOrThrow(note?.init({}) ?? Option.none()).state
          const second = Option.getOrThrow(note?.init({}) ?? Option.none()).state
          const edited = Option.getOrThrow(note?.update(first, { _tag: 'Edited', text: 'one' }, {}) ?? Option.none())
          assert.deepStrictEqual(edited.state, { text: 'one' })
          assert.deepStrictEqual(second, { text: '' }, 'a second instance starts empty')
          assert.isTrue(Option.isNone(note?.update(first, { _tag: 'Edited', text: 3 }, {}) ?? Option.none()), 'a foreign message is refused')
          const status = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'statusbar.items', id: 'scratchpad.status' })))
          assert.deepStrictEqual(Option.getOrThrow(status?.init({}) ?? Option.none()).state, { pinned: false })
        }).pipe(
          Effect.provide(
            local({ project: null, pluginLoad: 'off', plugins: [scratchpad] }).pipe(
              Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A runtime boot with every built-in (SQLite migrations included): seconds on a loaded machine.
    30_000,
  )
})
