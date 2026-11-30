// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { HistoryEntry } from '@maocode/plugin-host/contracts'
import type { PluginDetail, PluginSummary } from '@maocode/plugin-manager/contracts'
import { Effect } from 'effect'
import {
  LoadPluginDetail,
  LoadPlugins,
  LoadPluginVersions,
  PluginManagerMessage,
  PluginManagerNoDeps,
  RevertPluginVersion,
} from '../src/web/views/plugin-manager-component.ts'

const PLUGIN_FILE = 'installation/greeter.plugin.ts'

const summary = (fields: Partial<PluginSummary> & { readonly id: string }): PluginSummary => ({
  name: fields.id,
  description: '',
  kind: 'hot',
  status: 'enabled',
  version: null,
  source: PLUGIN_FILE,
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: false,
  onboarding: 0,
  diagnostics: [],
  ...fields,
})

const detailOf = (identity: string): PluginDetail => ({
  ...summary({ id: 'greeter', name: 'Greeter', version: `1.1.0+${identity}` }),
  config: null,
  configSchema: null,
  settings: { installation: { enabled: null, config: null }, project: null },
  requires: [],
  lock: null,
  steps: [],
})

/** The version the host stamps carries its content hash, which is what names the file the plugin loads from. */
const older = 'aaa1111beefc'
const serving = 'bbb2222beefd'
const detail = detailOf(serving)

/** One attempt to serve the plugin file: only the file's own content hash differs between versions. */
const version = (id: number, hash: string, status: HistoryEntry['status']): HistoryEntry => ({
  id,
  at: Date.UTC(2026, 10, 29, 8, id),
  manifest: `manifest-${id}`,
  files: { [PLUGIN_FILE]: hash },
  status,
})

/** The older version served and was superseded; the newer one serves now. */
const both = [version(1, older, 'good'), version(2, serving, 'active')]

const OTHER_FILE = 'installation/other.plugin.ts'
const EXTRA_FILE = 'project/extra.plugin.ts'

/**
 * A revert writes the whole recorded file set back: version 1 held `other.plugin.ts` at its first content and no
 * `extra.plugin.ts` at all, while what serves now carries a later edit of `other` and a plugin added since.
 */
const shared = [
  { ...version(1, older, 'good'), files: { [PLUGIN_FILE]: older, [OTHER_FILE]: 'ccc3333beefa' } },
  { ...version(2, serving, 'active'), files: { [PLUGIN_FILE]: serving, [OTHER_FILE]: 'ddd4444beefb', [EXTRA_FILE]: 'eee5555beefc' } },
]

/** The confirm a revert shows: the consequence that already exists, then the other plugins it touches. */
const confirmText = (version: number, also: string) =>
  `Revert to version ${version}? Its files are written back to disk, and the reverted version serves every caller.${also}`

const confirmOf = (id: number) => Locator.inside(Locator.attr('data-version', String(id)), Locator.tag('p'))

const revertOne = PluginManagerMessage.Changed({ notice: 'Reverted greeter to version 1 · generation 4', open: 'greeter' })
const loaded = PluginManagerMessage.Loaded({ plugins: [summary({ id: 'greeter', name: 'Greeter' })], packs: [] })

const openedRow = HtmlLocator.role('button', { name: 'Greeter details' })

describe('Settings › Plugins: a plugin file version list, and its revert, on Effect UI', () => {
  it.effect('scene: a plugin with two recorded versions shows two rows, naming each content hash and which one is live', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded)
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: both }))
        .expect(Locator.attr('data-version', '1'))
        .toExist()
        .expect(Locator.attr('data-version', '2'))
        .toExist()
        // The content hash names the version, and when it loaded says which attempt it was.
        .expect(Locator.text('aaa1111 · 2026-11-29 08:01'))
        .toExist()
        // The version that serves has nothing to revert to.
        .expect(Locator.inside(Locator.attr('data-version', '2'), Locator.attr('id', 'plugin-revert-2')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Revert on the older version asks first, and the confirm sends the revert once', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded)
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: both }))
        .expect(Locator.attr('id', 'plugin-revert-confirm-1'))
        .toBeAbsent()
        .click(Locator.attr('id', 'plugin-revert-1'))
        .expect(Locator.attr('id', 'plugin-revert-confirm-1'))
        .toExist()
        // This plugin is the only file these two versions differ on, so the confirm names nothing else.
        .expect(confirmOf(1))
        .toHaveText(confirmText(1, ''))
        .click(Locator.attr('id', 'plugin-revert-confirm-1'))
        .expectExact(RevertPluginVersion.make({ id: 'greeter', to: 1, restoreFiles: true }))
        .resolve(RevertPluginVersion, revertOne)
        .resolve(LoadPlugins, loaded)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detailOf(older) }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: [version(3, older, 'active')] }))
        .expect(Locator.attr('id', 'plugin-notice'))
        .toHaveText('Reverted greeter to version 1 · generation 4')
        .expect(Locator.attr('data-version', '3'))
        .toExist()
    }),
  )

  it.effect('scene: the revert confirm names the other plugin files the whole recorded set restores and removes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded)
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: shared }))
        .expect(confirmOf(1))
        .toBeAbsent()
        .click(Locator.attr('id', 'plugin-revert-1'))
        // `pluginsRevert({ restoreFiles: true })` writes the entry's whole file set back: another plugin's later edit is
        // overwritten, and a plugin added since loses its file. The confirm says so before anyone clicks.
        .expect(confirmOf(1))
        .toHaveText(confirmText(1, ` That also restores ${OTHER_FILE} and removes ${EXTRA_FILE}.`))
    }),
  )

  it.effect('story: a cancel asks nothing, and the change re-reads the versions the revert came from', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded)
        .send(PluginManagerMessage.Opened({ id: 'greeter' }))
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: both }))
        .send(PluginManagerMessage.AskedConfirm({ what: 'revert:1' }))
        .send(PluginManagerMessage.CancelledConfirm())
        .send(PluginManagerMessage.Revert({ to: 1 }))
        .expectExact(RevertPluginVersion.make({ id: 'greeter', to: 1, restoreFiles: true }))
        .resolve(RevertPluginVersion, revertOne)
        .resolve(LoadPlugins, loaded)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detailOf(older) }))
        .resolve(LoadPluginVersions, PluginManagerMessage.LoadedVersions({ entries: [version(3, older, 'active')] }))
      assert.strictEqual(s.model.confirming, '')
      assert.deepStrictEqual(
        s.model.versions.map(entry => entry.id),
        [3],
      )
    }),
  )
})
