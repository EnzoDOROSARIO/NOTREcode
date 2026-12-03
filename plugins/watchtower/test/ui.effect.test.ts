import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { Source, SourceDiff } from '../src/contracts.ts'
import { watchtowerPlugin } from '../src/index.ts'
import { watchtowerChip, watchtowerPanel } from '../src/ui-metadata.ts'
import watchtowerChipIsland, { LoadNew, WatchtowerChipMessage, WatchtowerChipNoDeps } from '../src/ui/chip.ts'
import watchtowerIsland, { GapRow, LoadOverview, ScanNow, WatchtowerMessage, WatchtowerNoDeps, type WatchSourceRow } from '../src/ui/watchtower.ts'
import { database } from './harness.ts'

/**
 * The Watchtower panel and its status chip (`plans/work/plugin-ui.md` chunk JJ3): the panel lists the watched projects
 * with their last scan (`watchtower.sources`), the “they have, we don’t” gaps and what changed since the last report
 * (`watchtower.featuremap`, `watchtower.diff`), and offers **Scan now** (`watchtower.scan`, a person’s action). The chip
 * in `statusbar.items` draws only when the last scan found commits the last report does not have yet.
 *
 * Neither island starts a timer: the weekly run kind is the scheduler, and the page only reads what a scan already
 * recorded. `watchtower.report` writes files, so the panel never offers it.
 */

const source = (id: string, name: string, over: Partial<Source> = {}): Source => ({ id, name, ...over })

const watched = (id: string, name: string, over: Partial<WatchSourceRow> = {}): WatchSourceRow => ({
  source: source(id, name),
  lastScanAt: 1_764_500_000_000,
  lastHead: 'a1b2c3d4e5f6a7b8c9d0',
  ...over,
})

const gap = (id: string, name: string, over: Partial<GapRow> = {}): GapRow => ({
  id,
  name,
  group: 'agent loop',
  ours: 'no',
  projects: ['Alpha'],
  ...over,
})

const change = (sourceId: string, subjects: ReadonlyArray<string>, over: Partial<SourceDiff> = {}): SourceDiff => ({
  sourceId,
  fromHead: '1111111111111111',
  toHead: '2222222222222222',
  commits: subjects.map((subject, index) => ({
    hash: `${'abcdef0123456789'.slice(0, 7)}${index}`.slice(0, 40),
    at: '2026-11-28T09:00:00.000Z',
    author: 'Someone',
    subject,
  })),
  featuresAdded: [],
  featuresRemoved: [],
  ...over,
})

const button = (name: string) => HtmlLocator.role('button', { name })

/** What one read of the panel answers: the sources, the gaps and the diff, with nothing refused. */
const loaded = (
  over: Partial<{
    rows: ReadonlyArray<WatchSourceRow>
    gaps: ReadonlyArray<GapRow>
    sinceAt: number | null
    sources: ReadonlyArray<SourceDiff>
    error: string
  }> = {},
) => WatchtowerMessage.Loaded({ rows: [], gaps: [], sinceAt: null, sources: [], error: '', ...over })

const chip = Locator.attr('data-watchtower', 'chip')

describe('the Watchtower panel', () => {
  it.effect('is contributed as a panel kind and a status chip, both islands of this plugin', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(watchtowerPanel, {
        _tag: 'PanelKind',
        plugin: 'watchtower',
        id: 'watchtower',
        title: 'Watchtower',
        description: 'What competing harnesses shipped lately.',
        icon: 'eye',
        // Two panels are useful side by side (the gaps and the sources), each with its own scroll.
        multiple: true,
        source: { _tag: 'Island', module: '@maocode/watchtower/ui/watchtower' },
      })
      assert.deepStrictEqual(watchtowerChip, {
        _tag: 'SlotItem',
        plugin: 'watchtower',
        slot: 'statusbar.items',
        id: 'watchtower.chip',
        title: 'Watchtower',
        source: { _tag: 'Island', module: '@maocode/watchtower/ui/chip' },
      })
    }),
  )

  it.effect('the modules the layout loads are the components with their reads provided', () =>
    Effect.sync(() => {
      assert.strictEqual(watchtowerIsland.events, IslandEvents)
      assert.strictEqual(watchtowerChipIsland.events, IslandEvents)
    }),
  )

  it.effect('scene: two sources, one never scanned, and the panel says which one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerNoDeps, {})
      s.resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha'), watched('beta', 'Beta', { lastScanAt: null, lastHead: null })] }))
        .expect(Locator.attr('data-source', 'alpha'))
        .toExist()
        .expect(Locator.attr('data-source-scan', 'alpha'))
        .toHaveText('scanned 2025-11-30 at a1b2c3d')
        .expect(Locator.attr('data-source-scan', 'beta'))
        .toHaveText('never scanned')
    }),
  )

  it.effect('scene: the gaps name the features they have and we do not, with the projects that have them', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerNoDeps, {})
      s.resolve(LoadOverview, loaded({ gaps: [gap('subagents', 'Subagents'), gap('tui', 'TUI', { ours: 'partial', projects: ['Alpha', 'Beta'] })] }))
        .expect(Locator.attr('data-gap', 'subagents'))
        .toHaveText('1. Subagents (agent loop) — they: Alpha; maocode: no')
        .expect(Locator.attr('data-gap', 'tui'))
        .toHaveText('2. TUI (agent loop) — they: Alpha, Beta; maocode: partial')
    }),
  )

  it.effect('scene: nothing new since the last report says so, and no gap says there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerNoDeps, {})
      s.resolve(LoadOverview, loaded())
        .expect(Locator.text('Nothing: every feature a watched project has, maocode has too.'))
        .toExist()
        .expect(Locator.text('No report recorded yet: everything scanned so far counts as new.'))
        .toExist()
    }),
  )

  it.effect('scene: the changes since the last report name each project and its new commits', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerNoDeps, {})
      s.resolve(
        LoadOverview,
        loaded({
          sinceAt: 1_764_500_000_000,
          sources: [change('alpha', ['Worktrees per session', 'Compaction keeps 20% free'], { featuresAdded: ['worktrees'] }), change('beta', [])],
        }),
      )
        .expect(Locator.attr('data-change', 'alpha'))
        .toHaveText(/2 new commit\(s\): Worktrees per session, Compaction keeps 20% free · new: worktrees/)
        .expect(Locator.attr('data-change', 'beta'))
        .toHaveText('No new commits since the last report.')
    }),
  )

  it.effect('scene: Scan now asks for one scan, and the panel says how much it scanned', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerNoDeps, {})
      s.resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha')] }))
        .click(button('Scan now'))
        // One click, one scan: the button is the person's action, never a poll.
        .expectExact(ScanNow.make())
        .resolve(ScanNow, WatchtowerMessage.Scanned({ sources: 1 }))
        .expect(Locator.attr('data-watchtower-notice'))
        .toHaveText('Scanned 1 source.')
        // The scan records a snapshot: the panel reads the sources and the diff again, once.
        .expectExact(LoadOverview)
        .resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha')] }))
    }),
  )

  it.effect('scene: two panels keep their own scrolling and their own notice', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(WatchtowerNoDeps, {})
      const second = yield* HtmlScene.make(WatchtowerNoDeps, {})
      first.resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha')] })).click(button('Scan now'))
      second.resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha'), watched('beta', 'Beta')] }))
      // The second panel never scanned: only the first holds a scan in flight.
      first.expect(button('Scan now')).toBeDisabled()
      second.expect(button('Scan now')).toBeDisabled(false)
      first
        .resolve(ScanNow, WatchtowerMessage.Scanned({ sources: 1 }))
        .resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha')] }))
        .expect(Locator.attr('data-watchtower-notice'))
        .toHaveText('Scanned 1 source.')
      // Each instance keeps its own notice and its own rows: one panel scanning changes nothing in the other.
      second.expect(Locator.text('Scanned 1 source.')).toBeAbsent()
      second.expect(Locator.attr('data-source', 'beta')).toExist()
      first.expect(Locator.attr('data-source', 'beta')).toBeAbsent()
    }),
  )

  it.effect('story: a refused read keeps what the panel already read and says why', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(WatchtowerNoDeps, {})
      s.resolve(LoadOverview, loaded({ rows: [watched('alpha', 'Alpha')] }))
      s.send(WatchtowerMessage.ClickedScan()).resolve(
        ScanNow,
        WatchtowerMessage.Failed({ message: 'OperationDenied: watchtower.scan is not exposed by this server' }),
      )
      assert.strictEqual(s.model.rows.length, 1)
      assert.strictEqual(s.model.busy, false)
      assert.strictEqual(s.model.error, 'OperationDenied: watchtower.scan is not exposed by this server')
    }),
  )

  it.live('loads in a kernel with a layout plugin, so the panel stays an optional contribution', () =>
    Effect.gen(function* () {
      const layoutBase = definePlugin({
        id: 'layout',
        version: '1.0.0',
        operations: [uiContributions],
        setup: Effect.succeed([contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
      })
      const kernel = yield* makeKernel([
        layoutBase,
        watchtowerPlugin({ home: '/tmp/maocode-watchtower-ui-test', sources: [source('alpha', 'Alpha', { localPath: '/tmp' })] }),
      ])
      const entries = yield* kernel.invoke(uiContributions, {})
      assert.deepInclude(
        entries.map(entry => entry.id),
        'watchtower',
      )
      const chipEntries = yield* kernel.invoke(uiContributions, { slot: 'statusbar.items' })
      assert.deepStrictEqual(
        chipEntries.map(entry => entry.id),
        ['watchtower.chip'],
      )
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )
})

describe('the Watchtower status chip', () => {
  it.effect('draws nothing, and no pill, while the last report has nothing newer', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerChipNoDeps, {})
      s.expectHas(LoadNew.make())
      s.resolve(LoadNew, WatchtowerChipMessage.Loaded({ newCommits: 0, sinceAt: 1_764_500_000_000 }))
      s.expect(chip).toBeAbsent()
      s.expect(Locator.text('Watchtower')).toBeAbsent()
    }),
  )

  it.effect('counts the commits the last scan found: "Watchtower · 3 new"', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerChipNoDeps, {})
      s.resolve(LoadNew, WatchtowerChipMessage.Loaded({ newCommits: 3, sinceAt: 1_764_500_000_000 }))
      s.expect(chip).toHaveText('Watchtower · 3 new')
    }),
  )

  it.effect('clicking it opens the panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerChipNoDeps, {})
      s.resolve(LoadNew, WatchtowerChipMessage.Loaded({ newCommits: 3, sinceAt: 1_764_500_000_000 }))
      s.click(chip).emitted(IslandEvents.OpenPanel({ kind: 'watchtower', params: {} }))
    }),
  )

  it.effect('a read this page may not make draws no pill, never an error in the status bar', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WatchtowerChipNoDeps, {})
      s.resolve(LoadNew, WatchtowerChipMessage.Failed())
      s.expect(chip).toBeAbsent()
    }),
  )
})
