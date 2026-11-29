// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@maocode/docklayout'
import { panelRequestOf } from '@maocode/docklayout/ui/body'
import { contributeUi, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { IslandParams } from '@maocode/web-plugin'
import { mountIsland } from '../src/web/effect-ui/island.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { appeared } from './fixtures/appeared.ts'
import { pluginEffectUi } from '../src/web/effect-ui/plugin-module.ts'

/**
 * The plugin UI API v2 (`plans/work/effect-ui-module-v2.md`): one module source, written for both hosts, served from a
 * plugin's real `ui/` folder over a real kernel. Declared `version: 2` the module draws an Effect UI component and the
 * page draws it as a child; declared without a version the same module gets the v1 API and answers with a Foldkit
 * `hosted` body the page's v1 host draws, so a plugin moves one module at a time instead of at once.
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
      const registry = createRegistry<IslandParams>()
      PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: kernel.invoke, effectUi: pluginEffectUi })

      const island = yield* Effect.promise(() => registry.load('graph.view'))
      assert.isDefined(island, 'the v2 module loads as a body the layout keeps')
      if (island === undefined) return
      // What the component emits reaches the layout as the panel request the page's own islands send.
      assert.deepStrictEqual(panelRequestOf(island, { _tag: 'OpenPanel', kind: 'thread', params: { threadId: 't1' } }), {
        kind: 'thread',
        params: { threadId: 't1' },
      })

      /** Draws a loaded body on its own element, and resolves with the text its v1 body painted. */
      const drawn = (key: string) =>
        Effect.gen(function* () {
          const body = yield* Effect.promise(() => registry.load(key))
          assert.isDefined(body, `${key} loads`)
          if (body === undefined) return ''
          const element = document.createElement('div')
          document.body.append(element)
          yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))
          yield* mountIsland({
            component: body.component,
            events: body.events,
            props: {},
            element,
            layer: Layer.succeed(IslandParams, IslandParams.of({})),
            onEvent: () => undefined,
          })
          return (yield* appeared(element, '[data-v1-body] p')).textContent
        })
      assert.strictEqual(yield* drawn('graph.legacy'), 'v1', 'the v1 host still draws a hosted body')
      // A version this page does not know is hosted as v1 too: one newer module does not cost the page its plugin UI.
      assert.strictEqual(yield* drawn('graph.future'), 'v1', 'a newer version degrades to v1')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('hands a v2 slot module its input through api.params, as text', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui'), { recursive: true })
      // A slot body that draws the thread its slot names: the input is read in a Command, through the page's own tag.
      yield* fs.writeFileString(
        path.join(root, 'ui', 'slot.js'),
        `export default api => {
  const Message = api.ui.UiSchema.TaggedEnum({ Read: { threadId: api.Schema.String } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  class ReadInput extends api.ui.Command.Service()('slot/ReadInput', { args: {}, success: Message }) {}
  const Slot = api.html.Html.component({ name: 'Slot', model: api.Schema.String, message: Message, events: Events }).make({
    init: $ => $.set('').run(ReadInput.make()),
    update: { Read: ($, { threadId }) => $.set(threadId) },
    view: (h, threadId) => h.p.attr('data-slot-thread', threadId).children(threadId),
  })
  const layer = ReadInput.toLayer(api.Effect.succeed(() => api.params.useSync(params => Message.Read({ threadId: params.threadId ?? '' }))))
  return { component: Slot.pipe(api.ui.Component.provide([layer])), events: Events }
}
`,
      )
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              {
                _tag: 'SlotItem',
                plugin: 'graph',
                slot: 'timeline.turn.footer',
                id: 'graph.footer',
                title: 'Footer',
                source: { _tag: 'Module', path: 'ui/slot.js', version: 2 },
              },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([layoutPlugin({ uiRoots: { graph: root } }), graph])
      const entries = yield* kernel.invoke(uiContributions, {})
      const registry = createRegistry<IslandParams>()
      PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: kernel.invoke, effectUi: pluginEffectUi })
      const island = yield* Effect.promise(() => registry.load('slot:timeline.turn.footer/graph.footer'))
      assert.isDefined(island, 'the v2 slot module answered with an island')
      if (island === undefined) return
      const element = document.createElement('div')
      document.body.append(element)
      // The module calls nothing over the connection: an empty scene answers no operation, so a stray call would fail.
      const scene = yield* SceneKernel.make({ scene: 'plugin-module-params', fixtures: [] })
      yield* mountIsland({
        component: island.component,
        events: island.events,
        props: {},
        element,
        layer: Layer.mergeAll(Layer.succeed(IslandParams, IslandParams.of({ threadId: 't-42' })), Layer.succeed(KernelClient, KernelClient.of(scene.client))),
        onEvent: () => undefined,
      })
      assert.strictEqual((yield* appeared(element, '[data-slot-thread="t-42"]')).textContent, 't-42')
      element.remove()
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it("loads Effect UI's namespaces lazily", async () => {
    const namespaces = await pluginEffectUi.load()
    assert.strictEqual(typeof namespaces.ui.UiSchema.TaggedEnum, 'function')
    assert.strictEqual(typeof namespaces.html.Html.component, 'function')
  })
})
