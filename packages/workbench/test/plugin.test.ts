import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import {
  contributeUi,
  uiContributions,
  uiModule,
  workbenchLayoutGet,
  workbenchLayoutReset,
  workbenchLayoutSet,
  workbenchPresetsGet,
  workbenchPresetsList,
  workbenchPresetsRemove,
  workbenchPresetsSave,
} from '../src/contracts.ts'
import { emptyLayout, type WorkbenchDocument, Layouts } from '../src/layout/index.ts'
import { workbenchPlugin } from '../src/plugin.ts'
import { exposureBase, services } from './harness.ts'

const twoColumns = (): WorkbenchDocument => {
  const opened = Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'notes' }), { kind: 'notes', params: { topic: 'b' } })
  return { version: 2, layout: Layouts.movePanel(opened, { panel: 'p2', to: { _tag: 'Edge', group: 'g1', edge: 'right' } }), states: { p0: { text: 'hello' } } }
}

describe('workbench plugin', () => {
  it.effect('saves a layout per device, migrates on read, resets on request', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([exposureBase, workbenchPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutGet, { device: 'laptop' }), { document: null, updatedAt: null })
      const document = twoColumns()
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutSet, { device: 'laptop', document }), { updatedAt: 1_000 })
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutGet, { device: 'laptop' }), { document, updatedAt: 1_000 })
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutGet, { device: 'phone' }), { document: null, updatedAt: null }, 'layouts are per device')

      const refused = yield* Effect.exit(
        kernel.invoke(workbenchLayoutSet, { device: 'laptop', document: { ...document, layout: { ...document.layout, active: 'g9' } } }),
      )
      assert.isTrue(Exit.isFailure(refused), 'an invalid tree is refused at the boundary')
      assert.deepStrictEqual((yield* kernel.invoke(workbenchLayoutGet, { device: 'laptop' })).document, document, 'the stored layout is kept')

      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutReset, { device: 'laptop', confirm: true }), { removed: true })
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutReset, { device: 'laptop', confirm: true }), { removed: false })
    }).pipe(Effect.provide(services)),
  )

  it.effect('boots without the mcp plugin: its exposure marks apply only when tools.exposed exists', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([workbenchPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(workbenchLayoutGet, { device: 'laptop' }), { document: null, updatedAt: null })
    }).pipe(Effect.provide(services)),
  )

  it.effect('names presets, lists them newest first, refuses a missing one with a hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, workbenchPlugin()])
      yield* TestClock.setTime(10)
      yield* kernel.invoke(workbenchPresetsSave, { name: 'Review', document: twoColumns() })
      yield* TestClock.setTime(20)
      yield* kernel.invoke(workbenchPresetsSave, {
        name: 'Focus',
        document: { version: 2, layout: Layouts.openPanel(emptyLayout, { kind: 'thread' }), states: {} },
      })
      assert.deepStrictEqual(yield* kernel.invoke(workbenchPresetsList, {}), {
        presets: [
          { name: 'Focus', panels: 1, updatedAt: 20 },
          { name: 'Review', panels: 2, updatedAt: 10 },
        ],
      })
      assert.deepStrictEqual((yield* kernel.invoke(workbenchPresetsGet, { name: 'Review' })).document, twoColumns())
      assert.deepStrictEqual(yield* kernel.invoke(workbenchPresetsRemove, { name: 'Review', confirm: true }), { removed: true })
      const missing = yield* Effect.flip(kernel.invoke(workbenchPresetsGet, { name: 'Review' }))
      assert.strictEqual(missing._tag, 'WorkbenchPresetMissing')
      assert.include('hint' in missing ? missing.hint : '', 'mao workbench presets list')
    }).pipe(Effect.provide(services)),
  )

  it.effect('loads a plugin that declares UI without the workbench plugin: its UI contribution is skipped', () =>
    Effect.gen(function* () {
      const graphPing = defineOperation({
        id: 'graph.ping',
        kind: 'query',
        description: 'Test-only query: proves a plugin that declares UI still loads and serves its own operations when the workbench plugin is off.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        operations: [graphPing],
        setup: Effect.succeed([
          contribute(graphPing).impl({ name: 'ping', run: () => Effect.succeed({ ok: true }) }),
          contributeUi({
            plugin: 'graph',
            entries: [{ _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'Graph', source: { _tag: 'Module', path: 'ui/graph.js' } }],
          }),
        ]),
      })
      const kernel = yield* makeKernel([graph])
      assert.deepStrictEqual(yield* kernel.invoke(graphPing, {}), { ok: true })
      assert.deepStrictEqual(
        (yield* kernel.generation).plugins.map(plugin => plugin.id),
        ['graph'],
        'the plugin is loaded, not excluded',
      )
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(kernel.operation('ui.contributions'))),
        'ui.contributions is not registered, so nothing claims the declaration',
      )
    }).pipe(Effect.provide(services)),
  )

  it.effect('lists the UI plugins contribute, filtered by slot', () =>
    Effect.gen(function* () {
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'Graph', source: { _tag: 'Module', path: 'ui/graph.js' } },
              {
                _tag: 'SlotItem',
                plugin: 'graph',
                slot: 'statusbar.items',
                id: 'graph.status',
                after: ['clock'],
                source: { _tag: 'Frame', path: 'ui/status.html' },
              },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([exposureBase, workbenchPlugin(), graph])
      assert.deepStrictEqual(
        (yield* kernel.invoke(uiContributions, {})).map(entry => entry.id),
        ['graph.view', 'graph.status'],
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(uiContributions, { slot: 'statusbar.items' })).map(entry => entry.id),
        ['graph.status'],
      )
      assert.deepStrictEqual(yield* kernel.invoke(uiContributions, { slot: 'sidebar.sections' }), [])
    }).pipe(Effect.provide(services)),
  )

  it.effect("serves a plugin's ui/ files with their hash and refuses paths outside it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui', 'parts'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'parts', 'panel.js'), 'export const body = 1\n')
      yield* fs.writeFileString(path.join(root, 'secret.txt'), 'nope')
      yield* fs.symlink(path.join(root, 'secret.txt'), path.join(root, 'ui', 'leak.js'))
      const kernel = yield* makeKernel([exposureBase, workbenchPlugin({ uiRoots: { graph: root } })])
      const served = yield* kernel.invoke(uiModule, { plugin: 'graph', path: 'ui/parts/panel.js' })
      assert.strictEqual(served.source, 'export const body = 1\n')
      assert.strictEqual(served.contentType, 'text/javascript')
      assert.match(served.sha256, /^[0-9a-f]{64}$/)
      for (const [plugin, file] of [
        ['graph', 'ui/../secret.txt'],
        ['graph', 'secret.txt'],
        ['graph', 'ui/leak.js'],
        ['graph', 'ui/missing.js'],
        ['other', 'ui/parts/panel.js'],
      ] as const) {
        const error = yield* Effect.flip(kernel.invoke(uiModule, { plugin, path: file }))
        assert.strictEqual(error._tag, 'UiModuleUnavailable', `${plugin}:${file}`)
      }
    }).pipe(Effect.provide(services)),
  )
})
