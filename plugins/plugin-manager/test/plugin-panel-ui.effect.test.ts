// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { PluginAnatomy, PluginDetail } from '../src/contracts.ts'
import { LoadPlugin, PluginPanelMessage, PluginPanelNoDeps } from '../src/ui/plugin.ts'

const detail = (id: string, extra: Partial<PluginDetail> = {}): PluginDetail => ({
  id,
  name: id,
  description: `${id} does a thing`,
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: false,
  area: 'general',
  icon: null,
  screenshots: 0,
  core: false,
  onboarding: 0,
  diagnostics: [],
  config: null,
  configSchema: null,
  settings: { installation: { enabled: null, config: null }, project: null },
  requires: [],
  lock: null,
  steps: [],
  ...extra,
})

const anatomy = (id: string, extra: Partial<PluginAnatomy> = {}): PluginAnatomy => ({
  id,
  name: id,
  area: 'general',
  status: 'enabled',
  operations: [],
  contributions: [],
  ui: [],
  cli: [],
  tui: [],
  settings: [],
  requires: [],
  calls: [],
  dependents: { turnsOff: [], degrades: [] },
  ...extra,
})

const inbox = PluginPanelMessage.Loaded({
  detail: detail('inbox', { configurable: true }),
  anatomy: anatomy('inbox', {
    operations: ['inbox.list'],
    ui: [{ plugin: 'inbox', kind: 'slot', id: 'inbox.badge', title: 'Unread notices', slot: 'thread.row.badges' }],
    settings: ['inbox.directory'],
    requires: [{ id: 'threads', range: null, found: '0.3.0', on: true }],
  }),
})

const usage = PluginPanelMessage.Loaded({ detail: detail('usage'), anatomy: anatomy('usage', { operations: ['usage.report'] }) })

describe('the plugin panel (VS Code extension editor, JetBrains plugin page)', () => {
  it.effect('names its tab after the plugin and leaves empty tabs out', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, usage)
        .emitted(IslandEvents.TitleChanged({ title: 'usage' }))
        .expect(Locator.attr('data-plugin-tab', 'contributions'))
        .toExist()
        .expect(Locator.attr('data-plugin-tab', 'settings'))
        .toBeAbsent()
        .expect(Locator.attr('data-plugin-tab', 'dependencies'))
        .toBeAbsent()
    }),
  )

  it.effect('two panels keep their own plugin and tab: switching one leaves the other where it was', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(PluginPanelNoDeps, {})
      const second = yield* HtmlScene.make(PluginPanelNoDeps, {})
      first.resolve(LoadPlugin, inbox).emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
      second.resolve(LoadPlugin, usage).emitted(IslandEvents.TitleChanged({ title: 'usage' }))
      first
        .click(Locator.attr('data-plugin-tab', 'dependencies'))
        .expect(Locator.attr('id', 'plugin-panel'))
        .toHaveAttribute('data-tab', 'dependencies')
        .expect(Locator.attr('data-plugin-section', 'requires'))
        .toHaveText('Needsthreads · on · 0.3.0')
      second
        .expect(Locator.attr('id', 'plugin-panel'))
        .toHaveAttribute('data-tab', 'overview')
        .expect(Locator.attr('id', 'plugin-panel'))
        .toHaveAttribute('data-plugin', 'usage')
    }),
  )

  it.effect('Edit in Settings asks the page for the plugin’s Settings section', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, inbox)
        .emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
        .click(Locator.attr('data-plugin-tab', 'settings'))
        .click(Locator.attr('id', 'plugin-panel-edit-settings'))
        .emitted(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'config:inbox' } }))
    }),
  )
})
