import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { MermaidDiagram, MermaidDocument } from '@maocode/web-plugin/diagram-frame'
import { Effect } from 'effect'
import type { PluginAnatomy, PluginDetail } from '../src/contracts.ts'
import { AnatomyCard } from '../src/ui/anatomy-card.ts'
import { LoadPlugin, LoadShot, PluginPanelMessage, PluginPanelNoDeps } from '../src/ui/plugin.ts'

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

  it.effect('the Overview draws the generated anatomy: needs → plugin → reaches', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginPanelNoDeps, {})
      s.resolve(LoadPlugin, inbox)
        .emitted(IslandEvents.TitleChanged({ title: 'inbox' }))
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
})
