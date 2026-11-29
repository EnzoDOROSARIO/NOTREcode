import { describe, expect, it } from '@effect/vitest'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { contributeUi, uiContributions } from '../src/contracts.ts'
import { orderContributions } from '../src/order.ts'
import { layoutPlugin } from '../src/plugin.ts'
import type { Invoke } from '../src/store.ts'
import type { IslandParams } from '@maocode/web-plugin'
import { createRegistry, slotItemKey } from '../src/ui/body.ts'
import { PluginUiV1 } from '../src/v1.ts'
import { exposureBase, services } from './harness.ts'
import { labelBody } from './ui-host.ts'

/** A v1 Notes body: its text is its State, its topic its Input. */
const notesBody = PluginUiV1.hosted({
  State: Schema.Struct({ text: Schema.String }),
  Message: Schema.TaggedUnion({ Edited: { text: Schema.String } }),
  Input: Schema.Struct({ topic: Schema.String }),
  init: () => ({ text: '' }),
  update: (_state, message) => ({ model: { text: message.text } }),
  render: options => options.h.p([], [options.state.text]),
})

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
    const notes = labelBody('notes')
    const registry = createRegistry<IslandParams>()
    let calls = 0
    let fail = true
    const unregister = registry.registerKind({
      id: 'notes',
      title: 'Notes',
      body: () => {
        calls++
        return fail ? Promise.reject(new Error('chunk 404')) : Promise.resolve(notes)
      },
    })
    await expect(registry.load('notes')).rejects.toThrow('chunk 404')
    fail = false
    const [first, second] = await Promise.all([registry.load('notes'), registry.load('notes')])
    expect(first).toBe(notes)
    expect(second).toBe(notes)
    expect(calls).toBe(2)
    expect(registry.loaded('notes')).toBe(notes)
    const version = registry.version()
    unregister()
    expect(registry.version()).toBe(version + 1)
    expect(registry.kind('notes')).toBeUndefined()
    expect(await registry.load('notes')).toBeUndefined()
  })

  it('lists a slot in declared order, and keeps slot keys apart from kind ids', () => {
    const registry = createRegistry<IslandParams>()
    const body = () => Promise.resolve(labelBody('item'))
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'b', after: ['a'], body })
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'a', body })
    registry.registerSlotItem({ slot: 'sidebar.sections', id: 'a', body })
    expect(orderContributions(registry.slotItems('statusbar.items')).ordered.map(item => item.id)).toEqual(['a', 'b'])
    expect(slotItemKey({ slot: 'statusbar.items', id: 'a' })).toBe('slot:statusbar.items/a')
  })

  it('checks every value crossing into a v1 hosted body', () => {
    expect(Option.isNone(notesBody.init({ topic: 4 }))).toBe(true)
    expect(Option.getOrThrow(notesBody.init({ topic: 'x' })).state).toEqual({ text: '' })
    expect(Option.isNone(notesBody.decodeState({ text: 1 }))).toBe(true)
    expect(Option.isNone(notesBody.update({ text: '' }, { _tag: 'Unknown' }, { topic: 'x' }))).toBe(true)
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

describe('v1 plugin modules', () => {
  it.effect("loads a plugin's v1 module through ui.module, with the Commands it starts with", () =>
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
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.loader', title: 'Loader', source: { _tag: 'Module', path: 'ui/loader.js' } },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([exposureBase, layoutPlugin({ uiRoots: { graph: root } }), graph])
      const invoke: Invoke = (operation, input) => kernel.invoke(operation, input)
      const entries = yield* kernel.invoke(uiContributions, {})
      const body = yield* PluginUiV1.load({ entries, id: 'graph.clicks', invoke })
      const state = Option.getOrThrow(body?.init({}) ?? Option.none()).state
      expect(state).toEqual({ clicks: 0 })
      expect(Option.getOrThrow(body?.update(state, { _tag: 'Clicked' }, {}) ?? Option.none()).state).toEqual({ clicks: 1 })

      // A module loads its data when it starts: init's Command calls the kernel through the API, its Message fills the State.
      const loader = yield* PluginUiV1.load({ entries, id: 'graph.loader', invoke })
      const started = Option.getOrThrow(loader?.init({}) ?? Option.none())
      expect(started.state).toEqual({ presets: null })
      expect(started.commands).toHaveLength(1)
      const loaded = yield* Effect.forEach(started.commands, command => command.effect)
      expect(loaded).toEqual([{ _tag: 'Loaded', presets: 0 }])
      expect(Option.getOrThrow(loader?.update(started.state, loaded[0], {}) ?? Option.none()).state).toEqual({ presets: 0 })
    }).pipe(Effect.provide(services)),
  )
})
