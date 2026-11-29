// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { IslandParams } from '@maocode/web-plugin'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { contributeUi, uiContributions, UiContribution } from '../src/contracts.ts'
import { documentVersion, emptyLayout, type Layout, Layouts } from '../src/layout/index.ts'
import { layoutPlugin } from '../src/plugin.ts'
import { PluginUi as FoldkitPluginUi } from '../src/sources.ts'
import type { Invoke } from '../src/store.ts'
import { createRegistry, slotItemKey } from '../src/ui/body.ts'
import { type PluginEffectUi, PluginUi } from '../src/ui/sources.ts'
import { exposureBase, services } from './harness.ts'
import { appeared, labelBody, mounted } from './ui-host.ts'

/**
 * `registry.test.ts`'s plugin UI sources on the Effect UI registry (`src/ui/sources.ts`): the same grants, refusals and
 * version handling, and every kind of contribution served from a real `ui/` folder over a real kernel, drawn by the
 * layout part as a child component.
 */

/** The page's half without the v1 host: this package holds Effect UI, not the page's lazily loaded Foldkit host. */
const effectUi: PluginEffectUi = {
  load: () => Promise.all([import('@effect/ui'), import('@effect/ui/html')]).then(([ui, html]) => ({ ui, html, params: IslandParams })),
  v1: () => Promise.reject(new Error('the v1 host is the page’s (apps/web/test/plugin-module-v1.effect.test.ts)')),
}

const clicksModule = `export default api => {
  const Message = api.ui.UiSchema.TaggedEnum({ Clicked: {} })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const Clicks = api.html.Html.component({ name: 'Clicks', model: api.Schema.Int, message: Message, events: Events }).make({
    init: () => 0,
    update: { Clicked: $ => $.set($.model + 1) },
    view: (h, clicks) => h.button.attr('data-clicks', '').on('click', Message.Clicked()).children('clicks ' + clicks),
  })
  return { component: Clicks, events: Events }
}
`

/** A module that loads its data when it starts: its Command calls `api.invoke`, its Message fills the model. */
const loaderModule = `export default api => {
  const Message = api.ui.UiSchema.TaggedEnum({ Loaded: { presets: api.Schema.Int } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  class Load extends api.ui.Command.Service()('graph/LoadPresets', { args: {}, success: Message }) {}
  const Loader = api.html.Html.component({ name: 'Loader', model: api.Schema.NullOr(api.Schema.Int), message: Message, events: Events }).make({
    init: $ => $.set(null).run(Load.make()),
    update: { Loaded: ($, { presets }) => $.set(presets) },
    view: (h, presets) => h.p.attr('data-loader', '').children(presets === null ? 'Loading' : presets + ' presets'),
  })
  const layer = Load.toLayer(api.Effect.succeed(() => api.Effect.map(api.Effect.orDie(api.invoke('docklayout.presets.list', {})), output => Message.Loaded({ presets: output.presets.length }))))
  return { component: Loader.pipe(api.ui.Component.provide([layer])), events: Events }
}
`

/** A layout with each kind open in its own group, so every body draws at once. */
const openEach = (kinds: ReadonlyArray<{ readonly kind: string; readonly params?: Layout['panels'][string]['params'] }>) =>
  kinds.reduce<Layout>(
    (layout, panel, index) => (index === 0 ? Layouts.openPanel(layout, panel) : Layouts.openPanel(layout, { ...panel, to: { _tag: 'Root', edge: 'right' } })),
    emptyLayout,
  )

describe('plugin UI sources on the Effect UI registry', () => {
  it('grants exact ids and prefix wildcards only', () => {
    expect(PluginUi.granted(['threads.list', 'backlog.*'], 'threads.list')).toBe(true)
    expect(PluginUi.granted(['threads.list', 'backlog.*'], 'backlog.create')).toBe(true)
    expect(PluginUi.granted(['threads.list', 'backlog.*'], 'threads.create')).toBe(false)
    expect(PluginUi.granted(['backlog.*'], 'backlogs.list')).toBe(false)
    expect(PluginUi.granted([], 'threads.list')).toBe(false)
  })

  it('grants a frame what its plugin serves plus the cross-plugin operations it declares it calls', () => {
    const table = PluginUi.grantTable([
      { id: 'compositions', exposes: ['compositions.get'], calls: ['operations.explain', 'operations.list'] },
      { id: 'backlog', exposes: ['backlog.*'], calls: [] },
    ])
    expect(table['compositions']).toEqual(['compositions.get', 'operations.explain', 'operations.list'])
    expect(table['backlog']).toEqual(['backlog.*'])
    expect(PluginUi.granted(table['backlog'] ?? [], 'operations.list')).toBe(false)
  })

  it('names an operation once when a plugin both serves and declares it', () => {
    const table = PluginUi.grantTable([{ id: 'graph', exposes: ['graph.list'], calls: ['graph.list', 'threads.list'] }])
    expect(table['graph']).toEqual(['graph.list', 'threads.list'])
  })

  it('refuses a module without the plugin UI factory, or answering neither body shape', async () => {
    const shared = PluginUi.sharedApi({ invoke: () => Effect.die('unused') })
    const v2 = { ...shared, version: 2 as const, ...(await effectUi.load()) }
    const v1 = { version: 1 as const, api: FoldkitPluginUi.pluginUiApi(() => Effect.die('unused')), host: () => expect.unreachable('nothing to host') }
    await expect(PluginUi.importModuleBody({ source: 'export const body = 1', name: 'graph/ui/a.js', version: 2, api: v2 })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: expect.stringContaining('has no default export'),
    })
    await expect(PluginUi.importModuleBody({ source: 'export default () => ({})', name: 'graph/ui/a.js', ...v1 })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: expect.stringContaining('did not return a hosted body'),
      hint: expect.stringContaining('api.hosted('),
    })
    await expect(PluginUi.importModuleBody({ source: 'export default () => ({})', name: 'graph/ui/a.js', version: 2, api: v2 })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: expect.stringContaining('did not return an Effect UI island'),
      hint: expect.stringContaining('{ component, events }'),
    })
    await expect(PluginUi.importModuleBody({ source: clicksModule, name: 'graph/ui/a.js', ...v1, api: { ...v1.api, ...v2 } })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: 'graph/ui/a.js answers with an Effect UI island, and this page hosts none',
    })
  })

  it('carries a module’s API version on the wire, and reads a version it does not know as no version at all', () => {
    const entry: UiContribution = {
      _tag: 'PanelKind',
      plugin: 'graph',
      id: 'graph.view',
      title: 'View',
      source: { _tag: 'Module', path: 'ui/view.js', version: 2 },
    }
    expect(Schema.encodeSync(UiContribution)(entry)).toEqual(entry)
    const versionless: UiContribution = { ...entry, source: { _tag: 'Module', path: 'ui/view.js' } }
    expect(Schema.encodeSync(UiContribution)(versionless)).toEqual(versionless)
    expect(Schema.decodeUnknownSync(UiContribution)({ ...entry, source: { _tag: 'Module', path: 'ui/view.js', version: 3 } })).toMatchObject({
      source: { _tag: 'Module', version: 3 },
    })
  })

  it('refuses a module when the page has no Effect UI, before it reads the file', async () => {
    const registry = createRegistry<IslandParams>()
    PluginUi.registerContributions({
      registry,
      entries: [
        { _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'View', source: { _tag: 'Module', path: 'ui/view.js', version: 2 } },
        { _tag: 'PanelKind', plugin: 'graph', id: 'graph.legacy', title: 'Legacy', source: { _tag: 'Module', path: 'ui/legacy.js' } },
      ],
      builtins: {},
      invoke: () => Effect.die('the page never reads a module it cannot host'),
    })
    await expect(registry.load('graph.view')).rejects.toThrow(/version 2 module .*graph\/ui\/view\.js.*update the web app/iu)
    await expect(registry.load('graph.legacy')).rejects.toThrow(/v1 module .*graph\/ui\/legacy\.js.*update the web app/iu)
  })

  it('refuses a built-in or an island the page does not have, naming the update', async () => {
    const registry = createRegistry<IslandParams>()
    PluginUi.registerContributions({
      registry,
      entries: [
        { _tag: 'PanelKind', plugin: 'graph', id: 'graph.builtin', title: 'Builtin', source: { _tag: 'Builtin', id: 'missing' } },
        { _tag: 'PanelKind', plugin: 'graph', id: 'graph.island', title: 'Island', source: { _tag: 'Island', module: '@maocode/graph/ui/view' } },
      ],
      builtins: {},
      invoke: () => Effect.die('unused'),
    })
    await expect(registry.load('graph.builtin')).rejects.toThrow('the page has no built-in view missing; update the web app')
    await expect(registry.load('graph.island')).rejects.toThrow('this page cannot host island @maocode/graph/ui/view; update the web app')
  })

  it.effect("registers ui.contributions entries with their plugin, icon and order, and draws a plugin's modules", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'clicks.js'), clicksModule)
      yield* fs.writeFileString(path.join(root, 'ui', 'loader.js'), loaderModule)
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              {
                _tag: 'PanelKind',
                plugin: 'graph',
                id: 'graph.clicks',
                title: 'Clicks',
                icon: 'panel',
                multiple: false,
                source: { _tag: 'Module', path: 'ui/clicks.js', version: 2 },
              },
              {
                _tag: 'SlotItem',
                plugin: 'graph',
                slot: 'statusbar.items',
                id: 'graph.status',
                title: 'Status',
                icon: 'unknown',
                after: ['clock'],
                before: ['zeta'],
                rank: 2,
                source: { _tag: 'Builtin', id: 'notes' },
              },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.loader', title: 'Loader', source: { _tag: 'Module', path: 'ui/loader.js', version: 2 } },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.island', title: 'Island', source: { _tag: 'Island', module: '@maocode/graph/ui/view' } },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([exposureBase, layoutPlugin({ uiRoots: { graph: root } }), graph])
      const invoke: Invoke = (operation, input) => kernel.invoke(operation, input)
      const registry = createRegistry<IslandParams>()
      const entries = yield* kernel.invoke(uiContributions, {})
      const notes = labelBody('notes')
      const island = labelBody('island')
      const islandsAsked: Array<{ readonly id: string; readonly module: string; readonly panel: boolean }> = []
      const dispose = PluginUi.registerContributions({
        registry,
        entries,
        invoke,
        effectUi,
        builtins: { notes: () => Promise.resolve(notes) },
        island: entry => {
          islandsAsked.push(entry)
          return Promise.resolve(island)
        },
        icons: name => (name === 'panel' ? 'mask-panel' : undefined),
      })
      expect(registry.kind('graph.clicks')).toMatchObject({ title: 'Clicks', multiple: false, plugin: 'graph', icon: 'mask-panel' })
      expect(registry.kind('graph.loader')).not.toHaveProperty('icon')
      expect(registry.kind('graph.loader')).not.toHaveProperty('multiple')
      const [status] = registry.slotItems('statusbar.items')
      expect(status).toMatchObject({ id: 'graph.status', plugin: 'graph', title: 'Status', after: ['clock'], before: ['zeta'], rank: 2 })
      expect(status).not.toHaveProperty('icon')
      expect(yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'statusbar.items', id: 'graph.status' })))).toBe(notes)
      const islandLoaded = yield* Effect.promise(() => registry.load('graph.island'))
      expect(islandLoaded?.component).toBe(island.component)
      expect(islandsAsked).toEqual([{ id: 'graph.island', module: '@maocode/graph/ui/view', panel: true }])

      const layout = openEach([{ kind: 'graph.clicks' }, { kind: 'graph.loader' }])
      const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) })
      const button = yield* appeared(element, '[data-clicks]', 'clicks 0')
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      yield* appeared(element, '[data-clicks]', 'clicks 1')
      // The module loads its data when it starts: its Command calls the kernel through the API, its Message fills the model.
      yield* appeared(element, '[data-loader]', '0 presets')

      dispose()
      expect(registry.kinds()).toEqual([])
      expect(registry.slotItems('statusbar.items')).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('hands an island the URL parameters it declares, under its panel params', () =>
    Effect.gen(function* () {
      const { html, ui } = yield* Effect.promise(effectUi.load)
      const Message = ui.UiSchema.TaggedEnum({ Read: { text: Schema.String } })
      const Events = ui.UiSchema.TaggedEnum({})
      class ReadParams extends ui.Command.Service<ReadParams>()('test/ReadParams', { args: {}, success: Message }) {}
      const Reader = html.Html.component({ name: 'Reader', model: Schema.String, message: Message, events: Events }).make({
        init: $ => $.set('').run(ReadParams.make()),
        update: { Read: ($, { text }) => $.set(text) },
        view: (h, text) => h.p.attr('data-read', '').children(text),
      })
      const layer = ReadParams.toLayer(
        Effect.gen(function* () {
          const params = yield* IslandParams
          return () => Effect.succeed(Message.Read({ text: `${params['tab'] ?? ''}/${params['topic'] ?? ''}` }))
        }),
      )
      const { PluginUrl } = yield* Effect.promise(() => import('@maocode/web-plugin/url'))
      const urlParams = Schema.Struct({ tab: Schema.String, topic: Schema.String })
      const registry = createRegistry<IslandParams>()
      PluginUi.registerContributions({
        registry,
        entries: [{ _tag: 'PanelKind', plugin: 'graph', id: 'graph.island', title: 'Island', source: { _tag: 'Island', module: '@maocode/graph/ui/view' } }],
        builtins: {},
        invoke: () => Effect.die('unused'),
        island: () => Promise.resolve({ component: Reader.pipe(ui.Component.provide([layer])), events: Events, urlParams }),
        search: () =>
          `?${PluginUrl.nameOf({ plugin: 'graph.island', name: 'tab' })}=history&${PluginUrl.nameOf({ plugin: 'graph.island', name: 'topic' })}=from-url`,
      })
      const layout = openEach([{ kind: 'graph.island', params: { topic: 'from-panel' } }])
      const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) })
      yield* appeared(element, '[data-read]', 'history/from-panel')
    }).pipe(Effect.scoped),
  )
})

describe('a plugin frame on the Effect UI registry', () => {
  it.effect('draws a sandboxed iframe on the frame route, refuses an ungranted call in the page and answers a granted one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui', 'boards'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'boards', 'main.html'), '<!doctype html><p>board</p>')
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [{ _tag: 'PanelKind', plugin: 'graph', id: 'graph.board', title: 'Board', source: { _tag: 'Frame', path: 'ui/boards/main.html' } }],
          }),
        ]),
      })
      const kernel = yield* makeKernel([exposureBase, layoutPlugin({ uiRoots: { graph: root } }), graph])
      const registry = createRegistry<IslandParams>()
      PluginUi.registerContributions({
        registry,
        entries: yield* kernel.invoke(uiContributions, {}),
        builtins: {},
        invoke: (operation, input) => kernel.invoke(operation, input),
        grants: PluginUi.grantTable([{ id: 'graph', exposes: ['graph.*'], calls: ['docklayout.presets.list'] }]),
      })
      const layout = openEach([{ kind: 'graph.board', params: { topic: 'roadmap' } }])
      const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) })
      const frame = yield* appeared(element, 'iframe[data-wb-frame="Board"]')
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
      expect(frame.getAttribute('src')).toBe('/ui/frame/graph/boards/main.html')
      expect(frame.getAttribute('title')).toBe('Board')
      // happy-dom loads no frame page over the network: a `srcdoc` gives the frame a window of its own to talk from.
      frame.setAttribute('srcdoc', '<p>board</p>')
      const frameWindow = frame instanceof HTMLIFrameElement ? frame.contentWindow : null
      expect(frameWindow).not.toBeNull()
      if (frameWindow === null) return

      /** Posts `data` to the page as the frame would, and resolves with the page's next answer of `type`. */
      const ask = (data: Schema.Json, type: string) =>
        Effect.callback<unknown>(resume => {
          const onAnswer = (event: MessageEvent) => {
            if (typeof event.data !== 'object' || event.data === null || event.data.type !== type) return
            frameWindow.removeEventListener('message', onAnswer)
            resume(Effect.succeed(event.data))
          }
          frameWindow.addEventListener('message', onAnswer)
          window.dispatchEvent(new MessageEvent('message', { data, source: frameWindow }))
          return Effect.sync(() => frameWindow.removeEventListener('message', onAnswer))
        })

      expect(yield* ask({ type: 'mao.ready' }, 'mao.init')).toMatchObject({ type: 'mao.init', input: { topic: 'roadmap' }, theme: { name: 'default' } })
      expect(yield* ask({ type: 'mao.invoke', id: 'r1', operation: 'threads.create', input: {} }, 'mao.result')).toEqual({
        type: 'mao.result',
        id: 'r1',
        ok: false,
        error: {
          message: 'threads.create is not granted to this view',
          hint: 'Grant the operation to the plugin in its settings, or ask the plugin author to request it.',
        },
      })
      expect(yield* ask({ type: 'mao.invoke', id: 'r2', operation: 'docklayout.presets.list', input: {} }, 'mao.result')).toEqual({
        type: 'mao.result',
        id: 'r2',
        ok: true,
        output: { presets: [] },
      })
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
