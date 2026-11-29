// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contributeUi, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { type PluginEffectUi, PluginUi } from '@maocode/docklayout/sources'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { mountIsland } from '../src/web/effect-ui/island.ts'
import { pluginEffectUi } from '../src/web/effect-ui/plugin-module.ts'
import { V1Host } from '../src/web/effect-ui/v1-host.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The deprecation window for v1 plugin modules (`plans/work/effect-ui-phase4.md` §2): a module that only answers
 * `api.hosted({...})` — no `api.version` check, no Effect UI — still draws inside an Effect UI page, through the v1
 * host, and its own messages still update it.
 */

/** A v1-only module, as a third-party plugin built before the plugin UI API v2 wrote it. */
const v1OnlyModule = (api: ReturnType<typeof V1Host.api>) => {
  const State = api.Schema.Struct({ count: api.Schema.Number })
  const Message = api.defineMessageUnion({ Pressed: {} })
  const view = api.defineView<typeof State.Type, typeof Message.Type, {}>((state, _input, h) =>
    h.button([h.Id('legacy-press'), h.OnClick(Message.Pressed())], [`Pressed ${state.count}`]),
  )
  return api.hosted({
    State,
    Message,
    Input: api.Schema.Struct({}),
    init: () => ({ count: 0 }),
    update: state => ({ model: { count: state.count + 1 } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}

/** The same kind of module as served from a plugin's `ui/` folder: it draws its panel's `topic` param and counts presses. */
const legacyModule = `export default api => {
  const State = api.Schema.Struct({ count: api.Schema.Number })
  const Message = api.defineMessageUnion({ Pressed: {} })
  const Input = api.Schema.Struct({ topic: api.Schema.String })
  const view = api.defineView((state, input, h) => h.button([h.DataAttribute('legacy', ''), h.OnClick(Message.Pressed())], [input.topic + ' ' + state.count]))
  return api.hosted({
    State, Message, Input,
    init: () => ({ count: 0 }),
    update: state => ({ model: { count: state.count + 1 } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
`

const services = Layer.provideMerge(temporaryDatabase('plugin-module-v1.db'), NodeServices.layer)

describe('the v1 plugin UI host', () => {
  it.live('draws a v1-only module inside an Effect UI root, and its own messages update it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const api = V1Host.api({ Schema, Effect, Option, invoke: () => Effect.succeed(null), toast: () => undefined })
        const island = V1Host.host(v1OnlyModule(api))
        const element = document.createElement('div')
        document.body.append(element)
        yield* mountIsland({
          component: island.component,
          events: island.events,
          props: {},
          element,
          layer: Layer.succeed(IslandParams, IslandParams.of({})),
          onEvent: () => undefined,
        })
        const button = yield* appeared(element, '#legacy-press', 'Pressed 0')
        assert.isNotNull(element.querySelector('[data-v1-body]'))
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        yield* appeared(element, '#legacy-press', 'Pressed 1')
      }),
    ),
  )

  it.effect('hosts a v1-only module registered on the Effect UI registry through the lazily loaded v1 host', () =>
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
      const registry = createRegistry<KernelClient | IslandParams>()
      let v1Loads = 0
      const effectUi: PluginEffectUi = {
        load: pluginEffectUi.load,
        v1: () => {
          v1Loads++
          return import('../src/web/effect-ui/v1-host.ts').then(module => ({ api: module.V1Host.api, host: module.V1Host.host }))
        },
      }
      PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: kernel.invoke, effectUi })
      assert.strictEqual(v1Loads, 0, 'the v1 host loads only when a v1 module is shown')

      const scene = yield* SceneKernel.make({ scene: 'plugin-module-v1', fixtures: [] })
      const draw = (key: string, topic: string) =>
        Effect.gen(function* () {
          const body = yield* Effect.promise(() => registry.load(key))
          assert.isDefined(body, `${key} loads as a body the layout draws`)
          if (body === undefined) return
          const element = document.createElement('div')
          document.body.append(element)
          yield* mountIsland({
            component: body.component,
            events: body.events,
            props: {},
            element,
            layer: Layer.mergeAll(Layer.succeed(IslandParams, IslandParams.of({ topic })), Layer.succeed(KernelClient, KernelClient.of(scene.client))),
            onEvent: () => undefined,
          })
          const button = yield* appeared(element, '[data-legacy]', `${topic} 0`)
          button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
          yield* appeared(element, '[data-legacy]', `${topic} 1`)
          element.remove()
        })
      yield* draw('graph.legacy', 'notes')
      // A version this page does not know is hosted as v1 too: one newer module does not cost the page its plugin UI.
      yield* draw('graph.future', 'later')
      assert.strictEqual(v1Loads, 2)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
