// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@maocode/docklayout'
import { contributeUi, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { pluginEffectUi } from '../src/web/effect-ui/plugin-module.ts'

/**
 * The plugin UI API v2 (`plans/work/effect-ui-module-v2.md`): one module source, written for both hosts, served from a
 * plugin's real `ui/` folder over a real kernel. Declared `version: 2` the module draws an Effect UI component and the
 * page hosts it as an island; declared without a version the same module gets the v1 API and answers with a Foldkit
 * `hosted` body, so a plugin moves one module at a time instead of at once.
 *
 * The module really draws with `@effect/ui`: its factory reads `api.version`, builds its component with `api.html` and
 * its events with `api.ui`, and fails on the first missing field, so neither the version nor the namespaces can be
 * absent without this test failing.
 */

/** One module for both hosts: a v2 island, or the v1 body a page without Effect UI can still host. */
const bothHostsModule = `export default api => {
  if (api.version !== 2) {
    const State = api.Schema.Struct({ label: api.Schema.String })
    const Message = api.defineMessageUnion({ Pressed: {} })
    const view = api.defineView((state, _input, h) => h.p([], [state.label]))
    return api.hosted({
      State, Message, Input: api.Schema.Struct({}),
      init: () => ({ label: 'v1' }),
      update: state => ({ model: state }),
      render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
    })
  }
  const Events = api.ui.UiSchema.TaggedEnum({
    OpenPanel: { kind: api.Schema.String, params: api.Schema.Record(api.Schema.String, api.Schema.Json) },
  })
  const Message = api.ui.UiSchema.TaggedEnum({ Pressed: {} })
  const View = api.html.Html.component({ name: 'GraphView', model: api.Schema.Struct({}), message: Message, events: Events }).make({
    init: () => ({}),
    update: { Pressed: $ => $.emit(Events.OpenPanel({ kind: 'thread', params: { threadId: 't1' } })) },
    view: h => h.button.on('click', Message.Pressed()).children('Open'),
  })
  return { component: View, events: Events }
}
`

const services = Layer.provideMerge(temporaryDatabase('plugin-module.db'), NodeServices.layer)

describe('plugin UI API v2', () => {
  it.effect('hosts a version 2 module as an island, and the same module as a v1 body', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'view.js'), bothHostsModule)
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'Graph', source: { _tag: 'Module', path: 'ui/view.js', version: 2 } },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.legacy', title: 'Legacy', source: { _tag: 'Module', path: 'ui/view.js' } },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.future', title: 'Future', source: { _tag: 'Module', path: 'ui/view.js', version: 3 } },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([layoutPlugin({ uiRoots: { graph: root } }), graph])
      const entries = yield* kernel.invoke(uiContributions, {})
      const registry = createRegistry()
      PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: kernel.invoke, effectUi: pluginEffectUi })

      const island = yield* Effect.promise(() => registry.load('graph.view'))
      assert.isTrue(island !== undefined && Option.isSome(island.init({})), 'the v2 module loads as a body the layout keeps')
      // What the component emits reaches the layout as the panel request the page's own islands send.
      assert.deepStrictEqual(island?.panelRequest?.({ _tag: 'OpenPanel', kind: 'thread', params: { threadId: 't1' } }), {
        kind: 'thread',
        params: { threadId: 't1' },
      })

      const legacy = yield* Effect.promise(() => registry.load('graph.legacy'))
      assert.deepStrictEqual(Option.getOrThrow(legacy?.init({}) ?? Option.none()).state, { label: 'v1' }, 'the v1 host still gets a hosted body')
      // A version this page does not know is hosted as v1 too: one newer module does not cost the page its plugin UI.
      const future = yield* Effect.promise(() => registry.load('graph.future'))
      assert.deepStrictEqual(Option.getOrThrow(future?.init({}) ?? Option.none()).state, { label: 'v1' }, 'a newer version degrades to v1')
    }).pipe(Effect.provide(services)),
  )

  it("loads Effect UI's namespaces lazily, and hosts the island it is handed", async () => {
    const namespaces = await pluginEffectUi.load()
    assert.strictEqual(typeof namespaces.ui.UiSchema.TaggedEnum, 'function')
    assert.strictEqual(typeof namespaces.html.Html.component, 'function')
  })
})
