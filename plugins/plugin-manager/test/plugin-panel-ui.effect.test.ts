import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { MermaidDiagram, MermaidDocument } from '@maocode/web-plugin/diagram-frame'
import { Effect } from 'effect'
import type { PluginAnatomy, PluginDetail } from '../src/contracts.ts'
import { AnatomyCard } from '../src/ui/anatomy-card.ts'
import { AskRevertVersion, LoadPlugin, LoadShot, LoadVersions, PluginPanelMessage, PluginPanelNoDeps, RevertVersion } from '../src/ui/plugin.ts'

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
  hosts: [],
  tags: [],
  onboarding: 0,
  diagnostics: [],
  config: null,
  configSchema: null,
  settings: { installation: { enabled: null, config: null }, project: null },
  requires: [],
  lock: null,
  steps: [],
  gallery: [],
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

const noVersions = PluginPanelMessage.VersionsLoaded({ notes: [], unread: [], entries: [] })

const usage = PluginPanelMessage.Loaded({ detail: detail('usage'), anatomy: anatomy('usage', { operations: ['usage.report'] }) })

describe('the plugin panel (VS Code extension editor, JetBrains plugin page)', () => {
  it.effect('names its tab after the plugin and leaves empty tabs out', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, usage)
        .emitted(IslandEvents.TitleChanged({ title: 'usage' }))
        .resolve(LoadVersions, noVersions)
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
      first
        .resolve(LoadPlugin, inbox)
        .emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
        .resolve(LoadVersions, noVersions)
      second
        .resolve(LoadPlugin, usage)
        .emitted(IslandEvents.TitleChanged({ title: 'usage' }))
        .resolve(LoadVersions, noVersions)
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

  /** Owner r26 #4 (golden rule 15): the Settings tab is Settings' own form for the plugin, never a JSON dump. */
  it.effect('the Settings tab draws Settings’ own form for the plugin', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, inbox)
        .emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
        .resolve(LoadVersions, noVersions)
        .click(Locator.attr('data-plugin-tab', 'settings'))
        .expect(Locator.attr('data-plugin-settings', 'inbox'))
        .toExist()
        .expect(Locator.tag('pre'))
        .toBeAbsent()
    }),
  )

  it.effect('the Overview draws the generated anatomy: needs → plugin → reaches', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, inbox)
        .emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
        .resolve(LoadVersions, noVersions)
        .expect(Locator.attr('data-anatomy-column', 'needs'))
        .toHaveText('NeedsPluginsthreads')
        .expect(Locator.attr('data-anatomy-column', 'plugin'))
        .toHaveText('inboxinbox.list')
        .expect(Locator.attr('data-anatomy-column', 'reaches'))
        .toHaveText('ReachesUIUnread notices · thread.row.badges')
    }),
  )

  it.effect('over 40 nodes each group folds to a count with an expander; the diagram frame starts on its readable source', () =>
    Effect.gen(function* () {
      const operations = Array.from({ length: 45 }, (_, index) => `big.op${index}`)
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, PluginPanelMessage.Loaded({ detail: detail('big'), anatomy: anatomy('big', { operations }) }))
        .emitted(IslandEvents.TitleChanged({ title: 'big' }))
        .resolve(LoadVersions, noVersions)
        .expect(Locator.attr('data-anatomy-group', 'operations'))
        .toHaveText('45 operations')
        .click(Locator.attr('data-anatomy-expand', 'operations'))
        .expect(Locator.attr('data-anatomy-group', 'operations'))
        .toHaveText(`45 operations${operations.join('')}`)
        .click(Locator.attr('id', 'plugin-anatomy-diagram'))
        .expectMount(MermaidDiagram({ source: AnatomyCard.mermaid(anatomy('big', { operations })) }))
        .expect(Locator.attr('data-anatomy-mermaid', ''))
        .toHaveAttribute('srcdoc', MermaidDocument.code(AnatomyCard.mermaid(anatomy('big', { operations }))))
    }),
  )

  it('offers the diagram only under 60 nodes, and draws one mermaid node per group', () => {
    const small = anatomy('inbox', { operations: ['inbox.list'], requires: [{ id: 'threads', range: null, found: '0.3.0', on: true }] })
    assert.isTrue(AnatomyCard.diagramOffered(small))
    assert.isFalse(AnatomyCard.diagramOffered(anatomy('big', { operations: Array.from({ length: 60 }, (_, index) => `big.op${index}`) })))
    const source = AnatomyCard.mermaid(small)
    assert.include(source, 'flowchart LR')
    assert.include(source, 'threads')
    assert.include(source, 'plugin["inbox · inbox.list"]')
    assert.include(source, 'need0["threads"] --> plugin')
    assert.include(
      AnatomyCard.mermaid(anatomy('big', { operations: ['a.b', 'a.c'], contributions: [{ operation: 'runs.start', phase: 'observe' }] })),
      'plugin --> reach0["observe · runs.start"]',
    )
  })

  it.effect('a plugin with screenshots shows them in a carousel instead of the anatomy (Raycast Store)', () =>
    Effect.gen(function* () {
      const gallery = [
        { file: 'artifacts/greeter-desktop-1.png', caption: 'The greeting', surface: 'desktop' as const },
        { file: 'artifacts/greeter-desktop-2.png', caption: 'Its settings', surface: 'desktop' as const },
      ]
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(
        LoadPlugin,
        PluginPanelMessage.Loaded({ detail: detail('greeter', { kind: 'installed', screenshots: 2, gallery }), anatomy: anatomy('greeter') }),
      )
        .emitted(IslandEvents.TitleChanged({ title: 'greeter' }))
        .resolve(LoadVersions, noVersions)
        .expectExact(LoadShot.make({ id: 'greeter', file: 'artifacts/greeter-desktop-1.png' }))
        .resolve(LoadShot, PluginPanelMessage.ShotLoaded({ file: 'artifacts/greeter-desktop-1.png', src: 'data:image/png;base64,AAAA' }))
        .expect(Locator.attr('id', 'plugin-shot-caption'))
        .toHaveText('The greeting · 1 of 2')
        .expect(Locator.attr('id', 'plugin-anatomy'))
        .toBeAbsent()
        .click(Locator.attr('id', 'plugin-shot-next'))
        .expectExact(LoadShot.make({ id: 'greeter', file: 'artifacts/greeter-desktop-2.png' }))
        .resolve(LoadShot, PluginPanelMessage.ShotLoaded({ file: 'artifacts/greeter-desktop-2.png', src: 'data:image/png;base64,BBBB' }))
        .expect(Locator.attr('id', 'plugin-shot-caption'))
        .toHaveText('Its settings · 2 of 2')
        .expect(Locator.attr('id', 'plugin-shot'))
        .toHaveAttribute('src', 'data:image/png;base64,BBBB')
    }),
  )

  it.effect('Versions lists its change notes newest first with the unread ones marked, and its file versions with a revert that asks first', () =>
    Effect.gen(function* () {
      const notes = [
        { plugin: 'greeter', version: '1.1.0', date: '2026-12-03', lines: ['Greets in French.'] as const },
        { plugin: 'greeter', version: '1.0.0', date: '2026-12-01', lines: ['First release.'] as const },
      ]
      const entry = (id: number, status: 'active' | 'good', hash: string) => ({
        id,
        at: Date.UTC(2026, 11, id),
        manifest: `m${id}`,
        files: { 'installation/greeter.plugin.ts': hash },
        status,
      })
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(
        LoadPlugin,
        PluginPanelMessage.Loaded({ detail: detail('greeter', { kind: 'hot', version: '1.1.0+bbbbbbbbbbbbbbbb' }), anatomy: anatomy('greeter') }),
      )
        .emitted(IslandEvents.TitleChanged({ title: 'greeter' }))
        .expectExact(LoadVersions.make({ id: 'greeter', hot: true }))
        .resolve(
          LoadVersions,
          PluginPanelMessage.VersionsLoaded({
            notes: notes.map(note => ({ ...note, lines: [...note.lines] })),
            unread: ['1.1.0'],
            entries: [entry(2, 'active', 'bbbbbbbbbbbbbbbbbbbb'), entry(1, 'good', 'aaaaaaaaaaaaaaaaaaaa')],
          }),
        )
        .click(Locator.attr('data-plugin-tab', 'versions'))
        .expect(Locator.attr('data-note', '1.1.0'))
        .toHaveAttribute('data-unread', 'true')
        .expect(Locator.attr('data-note', '1.0.0'))
        .toHaveAttribute('data-unread', 'false')
        .expect(Locator.attr('data-version', '2'))
        .toHaveAttribute('data-version-status', 'active')
        .click(Locator.attr('data-version-revert', '1'))
        .expectExact(AskRevertVersion.make({ id: 'greeter', to: 1 }))
        .resolve(AskRevertVersion, PluginPanelMessage.ConfirmedRevert({ to: 1 }))
        .expectExact(RevertVersion.make({ to: 1 }))
        .resolve(RevertVersion, PluginPanelMessage.Retried())
        .expectExact(LoadPlugin.make())
        .resolve(LoadPlugin, PluginPanelMessage.Failed({ message: 'scene' }))
    }),
  )
})
