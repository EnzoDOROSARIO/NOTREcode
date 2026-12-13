import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { layoutGet, layoutReset, layoutSet, layoutPresetsGet, layoutPresetsList, layoutPresetsRemove, layoutPresetsSave } from '../src/contracts.ts'
import { contributeUi, uiContributions, uiModule } from '@notrecode/runtime-contracts/ui'
import { emptyLayout, LayoutDocument, Layouts } from '../src/layout/index.ts'
import { layoutPlugin } from '../src/plugin.ts'
import { exposureBase, services } from './harness.ts'

const twoColumns = (): LayoutDocument => {
  const opened = Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'notes' }), { kind: 'notes', params: { topic: 'b' } })
  return { version: 2, layout: Layouts.movePanel(opened, { panel: 'p2', to: { _tag: 'Edge', group: 'g1', edge: 'right' } }), states: { p0: { text: 'hello' } } }
}

describe('layout plugin', () => {
  it.effect('saves a layout per device, migrates on read, resets on request', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: null, updatedAt: null })
      const document = twoColumns()
      assert.deepStrictEqual(yield* kernel.invoke(layoutSet, { device: 'laptop', document }), { updatedAt: 1_000 })
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document, updatedAt: 1_000 })
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'phone' }), { document: null, updatedAt: null }, 'layouts are per device')

      const refused = yield* Effect.exit(
        kernel.invoke(layoutSet, { device: 'laptop', document: { ...document, layout: { ...document.layout, active: 'g9' } } }),
      )
      assert.isTrue(Exit.isFailure(refused), 'an invalid tree is refused at the boundary')
      assert.deepStrictEqual((yield* kernel.invoke(layoutGet, { device: 'laptop' })).document, document, 'the stored layout is kept')

      assert.deepStrictEqual(yield* kernel.invoke(layoutReset, { device: 'laptop', confirm: true }), { removed: true })
      assert.deepStrictEqual(yield* kernel.invoke(layoutReset, { device: 'laptop', confirm: true }), { removed: false })
    }).pipe(Effect.provide(services)),
  )

  it.effect('carries layouts and presets saved under the former @notrecode/layout tables over', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const text = JSON.stringify(Schema.encodeSync(LayoutDocument)(twoColumns()))
      yield* sql`CREATE TABLE layout_documents (device TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`
      yield* sql`CREATE TABLE layout_presets (name TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`
      yield* sql`INSERT INTO layout_documents (device, document, updated_at) VALUES ('laptop', ${text}, 5)`
      yield* sql`INSERT INTO layout_presets (name, document, updated_at) VALUES ('Review', ${text}, 6)`
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: twoColumns(), updatedAt: 5 })
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsList, {}), {
        presets: [{ name: 'Review', panels: 2, shape: { left: false, right: false, bottom: false, main: 2 }, updatedAt: 6 }],
      })
    }).pipe(Effect.provide(services)),
  )

  it.effect('boots without the mcp plugin: its exposure marks apply only when tools.exposed exists', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: null, updatedAt: null })
    }).pipe(Effect.provide(services)),
  )

  it.effect('names presets, lists them newest first, refuses a missing one with a hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      yield* TestClock.setTime(10)
      yield* kernel.invoke(layoutPresetsSave, { name: 'Review', document: twoColumns() })
      yield* TestClock.setTime(20)
      yield* kernel.invoke(layoutPresetsSave, {
        name: 'Focus',
        document: { version: 2, layout: Layouts.openPanel(emptyLayout, { kind: 'thread' }), states: {} },
      })
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsList, {}), {
        presets: [
          // Each with the small map the layouts menu draws: two columns, or one group, no dock.
          { name: 'Focus', panels: 1, shape: { left: false, right: false, bottom: false, main: 1 }, updatedAt: 20 },
          { name: 'Review', panels: 2, shape: { left: false, right: false, bottom: false, main: 2 }, updatedAt: 10 },
        ],
      })
      assert.deepStrictEqual((yield* kernel.invoke(layoutPresetsGet, { name: 'Review' })).document, twoColumns())
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsRemove, { name: 'Review', confirm: true }), { removed: true })
      const missing = yield* Effect.flip(kernel.invoke(layoutPresetsGet, { name: 'Review' }))
      assert.strictEqual(missing._tag, 'LayoutPresetMissing')
      assert.include('hint' in missing ? missing.hint : '', 'notre docklayout presets list')
    }).pipe(Effect.provide(services)),
  )

  it.effect('loads a plugin that declares UI without the layout plugin: its UI contribution is skipped', () =>
    Effect.gen(function* () {
      const graphPing = defineOperation({
        id: 'graph.ping',
        kind: 'query',
        description: 'Test-only query: proves a plugin that declares UI still loads and serves its own operations when the layout plugin is off.',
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
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), graph])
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
      const kernel = yield* makeKernel([exposureBase, layoutPlugin({ uiRoots: { graph: root } })])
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
