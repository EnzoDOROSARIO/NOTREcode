import { describe, expect, it } from '@effect/vitest'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { contributeUi, uiContributions, UiContribution } from '../src/contracts.ts'
import { orderContributions } from '../src/order.ts'
import { layoutPlugin } from '../src/plugin.ts'
import { createRegistry, slotItemKey } from '../src/registry.ts'
import { PluginUi } from '../src/sources.ts'
import type { Invoke } from '../src/store.ts'
import { notesBody } from './demo/panels.ts'
import { exposureBase, services } from './harness.ts'

describe('contribution order', () => {
  it('honours before/after, breaks ties by rank then id, ignores unknown ids', () => {
    const { ordered, cycle } = orderContributions([
      { id: 'zeta' },
      { id: 'clock', rank: -1 },
      { id: 'git', after: ['clock'], before: ['zeta', 'missing'] },
      { id: 'alpha', after: ['git'] },
    ])
    expect(ordered.map(item => item.id)).toEqual(['clock', 'git', 'alpha', 'zeta'])
    expect(cycle).toEqual([])
  })

  it('reports a cycle and still places every item, in tie-break order', () => {
    const { ordered, cycle } = orderContributions([{ id: 'a', after: ['b'] }, { id: 'b', after: ['a'] }, { id: 'c' }])
    expect(ordered.map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(cycle).toEqual(['a', 'b'])
  })
})

describe('registry', () => {
  it('loads a body once for concurrent callers, retries after a failure, forgets it on unregister', async () => {
    const registry = createRegistry()
    let calls = 0
    let fail = true
    const unregister = registry.registerKind({
      id: 'notes',
      title: 'Notes',
      body: () => {
        calls++
        return fail ? Promise.reject(new Error('chunk 404')) : Promise.resolve(notesBody)
      },
    })
    await expect(registry.load('notes')).rejects.toThrow('chunk 404')
    fail = false
    const [first, second] = await Promise.all([registry.load('notes'), registry.load('notes')])
    expect(first).toBe(notesBody)
    expect(second).toBe(notesBody)
    expect(calls).toBe(2)
    expect(registry.loaded('notes')).toBe(notesBody)
    const version = registry.version()
    unregister()
    expect(registry.version()).toBe(version + 1)
    expect(registry.kind('notes')).toBeUndefined()
    expect(await registry.load('notes')).toBeUndefined()
  })

  it('lists a slot in declared order, and keeps slot keys apart from kind ids', () => {
    const registry = createRegistry()
    const body = () => Promise.resolve(notesBody)
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'b', after: ['a'], body })
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'a', body })
    registry.registerSlotItem({ slot: 'sidebar.sections', id: 'a', body })
    expect(orderContributions(registry.slotItems('statusbar.items')).ordered.map(item => item.id)).toEqual(['a', 'b'])
    expect(slotItemKey({ slot: 'statusbar.items', id: 'a' })).toBe('slot:statusbar.items/a')
  })

  it('checks every value crossing into a hosted body', () => {
    expect(Option.isNone(notesBody.init({ topic: 4 }))).toBe(true)
    expect(Option.getOrThrow(notesBody.init({ topic: 'x' })).state).toEqual({ text: '' })
    expect(Option.isNone(notesBody.decodeState({ text: 1 }))).toBe(true)
    expect(Option.isNone(notesBody.update({ text: '' }, { _tag: 'Unknown' }, {}))).toBe(true)
    expect(Option.getOrThrow(notesBody.encodeState({ text: 'hi' }))).toEqual({ text: 'hi' })
  })
})

const pluginModule = `export default api => {
  const State = api.Schema.Struct({ clicks: api.Schema.Int })
  const Message = api.defineMessageUnion({ Clicked: {} })
  const Input = api.Schema.Struct({})
  const view = api.defineView((state, _input, h) => h.button([h.OnClick(Message.Clicked())], ['clicks ' + state.clicks]))
  return api.hosted({
    State, Message, Input,
    init: () => ({ clicks: 0 }),
    update: state => ({ model: { clicks: state.clicks + 1 } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
`

/** A module that loads its data when it starts: `init` returns `[state, commands]`, the Command calls `api.invoke`. */
const loaderModule = `export default api => {
  const State = api.Schema.Struct({ presets: api.Schema.NullOr(api.Schema.Int) })
  const Message = api.defineMessageUnion({ Loaded: { presets: api.Schema.Int } })
  const Load = api.Command.define('LoadPresets', {
    messages: [Message.Loaded],
    execute: api.Effect.map(api.invoke('docklayout.presets.list', {}), output => Message.Loaded({ presets: output.presets.length })),
  })
  const view = api.defineView((state, _input, h) => h.p([], [state.presets === null ? 'Loading' : state.presets + ' presets']))
  return api.hosted({
    State, Message, Input: api.Schema.Struct({}),
    init: () => [{ presets: null }, [Load()]],
    update: (_state, message) => ({ model: { presets: message.presets } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
`

describe('plugin UI sources', () => {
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
    // A plugin declaring nothing extra gets nothing extra: the panel it ships cannot read another plugin's registry.
    expect(PluginUi.granted(table['backlog'] ?? [], 'operations.list')).toBe(false)
  })

  it('names an operation once when a plugin both serves and declares it', () => {
    const table = PluginUi.grantTable([{ id: 'graph', exposes: ['graph.list'], calls: ['graph.list', 'threads.list'] }])
    expect(table['graph']).toEqual(['graph.list', 'threads.list'])
  })

  it('refuses a module without the plugin UI factory', async () => {
    const api = PluginUi.pluginUiApi(() => Effect.die('unused'))
    await expect(PluginUi.importModuleBody({ source: 'export const body = 1', api, name: 'graph/ui/a.js' })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: expect.stringContaining('has no default export'),
    })
    await expect(PluginUi.importModuleBody({ source: 'export default () => ({})', api, name: 'graph/ui/a.js' })).rejects.toMatchObject({
      _tag: 'UiModuleUnavailable',
      message: expect.stringContaining('did not return a hosted body'),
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
    // A version this page does not know still decodes: the module is hosted as v1, so one newer entry does not cost the
    // page every plugin's UI.
    expect(Schema.decodeUnknownSync(UiContribution)({ ...entry, source: { _tag: 'Module', path: 'ui/view.js', version: 3 } })).toMatchObject({
      source: { _tag: 'Module', version: 3 },
    })
  })

  it('refuses a version 2 module when the page has no Effect UI, before it reads the file', async () => {
    const registry = createRegistry()
    const entries: ReadonlyArray<UiContribution> = [
      { _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'View', source: { _tag: 'Module', path: 'ui/view.js', version: 2 } },
    ]
    PluginUi.registerContributions({
      registry,
      entries,
      builtins: {},
      invoke: () => Effect.die('the page never reads a module it cannot host'),
    })
    await expect(registry.load('graph.view')).rejects.toThrow(/version 2 module .*graph\/ui\/view\.js.*update the web app/iu)
  })

  it.effect("registers ui.contributions entries and loads a plugin's module through ui.module", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'clicks.js'), pluginModule)
      yield* fs.writeFileString(path.join(root, 'ui', 'loader.js'), loaderModule)
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.clicks', title: 'Clicks', multiple: false, source: { _tag: 'Module', path: 'ui/clicks.js' } },
              { _tag: 'SlotItem', plugin: 'graph', slot: 'statusbar.items', id: 'graph.status', source: { _tag: 'Builtin', id: 'notes' } },
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.loader', title: 'Loader', source: { _tag: 'Module', path: 'ui/loader.js' } },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([exposureBase, layoutPlugin({ uiRoots: { graph: root } }), graph])
      const invoke: Invoke = (operation, input) => kernel.invoke(operation, input)
      const registry = createRegistry()
      const entries = yield* kernel.invoke(uiContributions, {})
      const dispose = PluginUi.registerContributions({ registry, entries, invoke, builtins: { notes: () => Promise.resolve(notesBody) } })
      expect(registry.kind('graph.clicks')).toMatchObject({ title: 'Clicks', multiple: false, plugin: 'graph' })
      const body = yield* Effect.promise(() => registry.load('graph.clicks'))
      const state = Option.getOrThrow(body?.init({}) ?? Option.none()).state
      expect(state).toEqual({ clicks: 0 })
      expect(Option.getOrThrow(body?.update(state, { _tag: 'Clicked' }, {}) ?? Option.none()).state).toEqual({ clicks: 1 })
      expect(yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'statusbar.items', id: 'graph.status' })))).toBe(notesBody)

      // A module loads its data when it starts: init's Command calls the kernel through the API, its Message fills the State.
      const loader = yield* Effect.promise(() => registry.load('graph.loader'))
      const started = Option.getOrThrow(loader?.init({}) ?? Option.none())
      expect(started.state).toEqual({ presets: null })
      expect(started.commands).toHaveLength(1)
      const loaded = yield* Effect.forEach(started.commands, command => command.effect)
      expect(loaded).toEqual([{ _tag: 'Loaded', presets: 0 }])
      expect(Option.getOrThrow(loader?.update(started.state, loaded[0], {}) ?? Option.none()).state).toEqual({ presets: 0 })
      dispose()
      expect(registry.kinds()).toEqual([])
    }).pipe(Effect.provide(services)),
  )
})
