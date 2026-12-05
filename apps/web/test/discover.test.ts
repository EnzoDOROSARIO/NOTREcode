// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { DiscoverProjection } from '@maocode/discover-ui/catalog'
import type { PluginSummary } from '@maocode/plugin-manager/contracts'
import { Effect } from 'effect'
import { DiscoverMessage, DiscoverNoDeps, LoadCatalog, LoadPlugins, LoadSteps, Toggle } from '../src/web/views/discover-component.ts'

/**
 * The in-app Discover panel while it reads: installed plugins come from `plugins.list`, the catalog prose and evidence
 * from the shared projection (A/D), and a switch goes through the plugin manager's own `plugins.enable`/`plugins.disable`
 * — never a second mutation path. Each read is settled with the answer the operation gives, so the panel is tested as
 * the shell mounts it, and two panels are two mounts, so each keeps its own selected plugin.
 */

/** One plugin as `plugins.list` answers it, with the fields this panel reads spelled out. */
const plugin = (id: string, extra: Partial<PluginSummary> = {}): PluginSummary => ({
  id,
  name: id,
  description: `${id} does a thing`,
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  exposes: [`${id}.list`],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: true,
  area: null,
  icon: null,
  screenshots: 0,
  core: false,
  hosts: [],
  tags: [],
  onboarding: 0,
  diagnostics: [],
  ...extra,
})

/** A projection holding one documented plugin and one this installation does not load. */
const projection: DiscoverProjection = {
  version: 1,
  entries: [
    {
      id: 'goals',
      source: 'builtin',
      description: 'goals does a thing',
      pitch: 'keep a goal in view while you work',
      readme: null,
      version: '1.0.0',
      enabledByDefault: true,
      permissions: [],
      operations: ['goals.list'],
      settings: [],
      keySettings: [{ key: 'goals.maxRounds', text: 'how many rounds a goal may take' }],
      useCases: ['a long refactor you want to finish'],
      screenshots: [],
      recordings: [],
      features: [],
      featuresSource: 'none',
      missing: ['features', 'evidence'],
    },
    {
      id: 'backlog',
      source: 'builtin',
      description: 'backlog does a thing',
      pitch: 'track what is left to do',
      readme: null,
      version: null,
      enabledByDefault: false,
      permissions: [],
      operations: [],
      settings: [],
      keySettings: [],
      useCases: [],
      screenshots: [],
      recordings: [],
      features: [],
      featuresSource: 'none',
      missing: ['version'],
    },
  ],
  media: [],
}

/** The change a write reports: the file it wrote and the generation it produced. */
const changed = (id: string) => ({
  id,
  files: [{ file: 'installation/config.json', change: 'wrote' }],
  generation: { generation: 7, added: [], removed: [], changed: [id] },
})

/** One mounted panel; the catalog read is settled by each case with the page's own answer. */
const scene = () => HtmlScene.make(DiscoverNoDeps, {})

/** The button inside one row: the panel's list is buttons, so a row is reached by its plugin id and clicked. */
const rowButton = (id: string) => Locator.inside(Locator.attr('data-plugin', id), Locator.tag('button'))

describe('Discover panel', () => {
  it.effect('lists the installation from plugins.list and says the catalog is missing instead of inventing prose', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals'), plugin('backlog', { status: 'disabled' })] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .expect(Locator.attr('data-plugin', 'goals'))
        .toExist()
        .expect(Locator.attr('data-plugin', 'backlog'))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-plugin', 'backlog'), Locator.attr('data-state', 'disabled')))
        .toExist()
        // Nothing claims a description: the catalog is where prose comes from, and this mount was handed none.
        .expect(Locator.text('no catalog'))
        .toExist()
        .expect(Locator.text('node --run docs:build'))
        .toExist()
    }),
  )

  it.effect('shows installed, available and unknown states, with the catalog prose of a documented plugin', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogAnswered({ entries: projection.entries }))
        .resolve(
          LoadPlugins,
          DiscoverMessage.LoadedPlugins({
            plugins: [
              plugin('goals'),
              plugin('harnesses', { status: 'failed', missing: [{ id: 'harnesses.key', kind: 'runtime', fix: 'store the key with mao setup' }] }),
            ],
          }),
        )
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        // goals is installed and documented; backlog is documented and not in this installation; harnesses is loaded here
        // and unknown to this catalog.
        .expect(Locator.inside(Locator.attr('data-plugin', 'goals'), Locator.attr('data-state', 'enabled')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-plugin', 'backlog'), Locator.attr('data-state', 'available')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-plugin', 'harnesses'), Locator.attr('data-state', 'unknown')))
        .toExist()
        .expect(Locator.text('no catalog'))
        .toBeAbsent()
        .click(rowButton('backlog'))
        .expect(Locator.attr('data-view', 'detail'))
        .toExist()
        .expect(Locator.text('track what is left to do'))
        .toExist()
        .expect(Locator.text('not in this installation'))
        .toExist()
    }),
  )

  it.effect('switches a plugin through plugins.disable and reports the file and generation the operation wrote', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals')] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .click(rowButton('goals'))
        .expect(HtmlLocator.role('button', { name: 'Disable' }))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Disable' }))
        .expectHas(Toggle)
        .resolve(Toggle, DiscoverMessage.Toggled({ id: 'goals', result: changed('goals') }))
        .expect(Locator.inside(Locator.attr('id', 'discover-notice'), Locator.attr('data-tone', 'info')))
        .toExist()
        .expect(Locator.text('installation/config.json'))
        .toExist()
        .expect(Locator.text('generation 7'))
        .toExist()
        // The write reloaded the installation: the list is read again, and the row now says the plugin is off.
        .expectHas(LoadPlugins)
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals', { status: 'disabled' })] }))
        .expect(Locator.inside(Locator.attr('data-plugin', 'goals'), Locator.attr('data-state', 'disabled')))
        .toExist()
    }),
  )

  it.effect('shows the refusal a switch answers with, not a success', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals', { status: 'disabled' })] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .click(rowButton('goals'))
        .click(HtmlLocator.role('button', { name: 'Enable' }))
        .resolve(Toggle, DiscoverMessage.FailedWrite({ message: 'goals needs the key goals.token: mao plugins configure goals' }))
        .expect(Locator.inside(Locator.attr('id', 'discover-notice'), Locator.attr('data-tone', 'error')))
        .toExist()
        .expect(Locator.text('goals needs the key goals.token'))
        .toExist()
        .expect(Locator.inside(Locator.attr('id', 'discover-notice'), Locator.attr('data-tone', 'info')))
        .toBeAbsent()
    }),
  )

  it.effect('two panels keep their own selected plugin', () =>
    Effect.gen(function* () {
      const list = [plugin('goals'), plugin('backlog', { status: 'disabled' })]
      const first = yield* scene()
      const second = yield* scene()
      const catalog = DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' })
      first
        .resolve(LoadCatalog, catalog)
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: list }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
      second
        .resolve(LoadCatalog, catalog)
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: list }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
      first.click(rowButton('goals'))
      second.click(rowButton('backlog'))
      first.expect(Locator.inside(Locator.attr('id', 'discover-detail'), Locator.attr('data-plugin', 'goals'))).toExist()
      second.expect(Locator.inside(Locator.attr('id', 'discover-detail'), Locator.attr('data-plugin', 'backlog'))).toExist()
      second.expect(Locator.inside(Locator.attr('id', 'discover-detail'), Locator.attr('data-plugin', 'goals'))).toBeAbsent()
      assert.notStrictEqual(first, second)
    }),
  )

  it.effect('says the setup steps are still being read, then shows the refusal onboarding.status answers with', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals')] }))
        .click(rowButton('goals'))
        // `onboarding.status` has not answered: the detail's steps say they are being read, and claim no absence yet.
        .expect(Locator.inside(Locator.attr('id', 'discover-detail'), HtmlLocator.role('status')))
        .toHaveText('Reading setup steps…')
        .expect(Locator.attr('id', 'discover-steps'))
        .toHaveText('Reading setup steps…')
        .expect(Locator.text('no setup step left for this plugin'))
        .toBeAbsent()
        // A refusal is the steps read's own: the list it shares the page with still stands.
        .resolve(LoadSteps, DiscoverMessage.StepsFailed({ message: 'onboarding.status answered no report: run `mao doctor`' }))
        .expect(Locator.inside(Locator.attr('id', 'discover-detail'), HtmlLocator.role('alert')))
        .toHaveText('onboarding.status answered no report: run `mao doctor`')
        .expect(Locator.attr('id', 'discover-steps'))
        .toHaveText('onboarding.status answered no report: run `mao doctor`')
        .expect(Locator.text('no setup step left for this plugin'))
        .toBeAbsent()
        .expect(Locator.attr('data-plugin', 'goals'))
        .toExist()
        // The plugins read answered: a steps refusal is not a plugin-list failure.
        .expect(Locator.attr('id', 'discover-loading'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'discover-error'))
        .toBeAbsent()
    }),
  )

  it.effect('says a selected plugin has no setup step left only once onboarding.status answered an empty list', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals')] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .click(rowButton('goals'))
        .expect(Locator.text('no setup step left for this plugin'))
        .toExist()
        .expect(Locator.text('Reading setup steps…'))
        .toBeAbsent()
    }),
  )

  it.effect('the setup steps of the selected plugin come from onboarding.status', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app: `node --run docs:build` writes it.' }))
        .resolve(LoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [plugin('goals')] }))
        .resolve(
          LoadSteps,
          DiscoverMessage.LoadedSteps({
            steps: [
              {
                plugin: 'goals',
                id: 'key',
                title: 'Store a model key',
                status: 'todo',
                optional: false,
                unattended: 'leave',
                hint: 'mao setup stores it',
                command: 'mao setup',
                action: null,
              },
            ],
          }),
        )
        .click(rowButton('goals'))
        .expect(Locator.inside(Locator.attr('id', 'discover-steps'), Locator.attr('data-step', 'key')))
        .toExist()
        .expect(Locator.inside(Locator.attr('id', 'discover-steps'), Locator.attr('data-state', 'current')))
        .toExist()
        .expect(Locator.text('Store a model key'))
        .toExist()
        .expect(Locator.text('mao setup'))
        .toExist()
    }),
  )
})
