import { assert, describe, it } from '@effect/vitest'
import type { Cell, FeatureMap, FeatureRow, FeatureStatus } from '../src/contracts.ts'
import { catalog } from '../src/catalog.ts'
import { Comparison } from '../src/render.ts'
import type { Snapshot } from '../src/store.ts'

const cell = (status: FeatureStatus, text = 'evidence'): Cell => ({ status, origin: 'curated', evidence: [{ text }], review: null })

const row = (id: string, priority: number, ours: FeatureStatus, a: FeatureStatus, b: FeatureStatus): FeatureRow => ({
  id,
  group: 'tools',
  name: `Feature ${id}`,
  priority,
  ours: cell(ours, `ours ${id}`),
  cells: { a: cell(a), b: cell(b) },
})

const map: FeatureMap = {
  at: Date.UTC(2026, 10, 24),
  scanId: 'scan-1',
  curatedAt: '2026-11-24',
  projects: [
    { id: 'a', name: 'A', cohort: null, head: 'abcdef1234567', scannedAt: Date.UTC(2026, 10, 24) },
    { id: 'b', name: 'B', cohort: null, head: null, scannedAt: null },
  ],
  rows: [
    row('late', 9, 'no', 'yes', 'yes'),
    row('first', 1, 'partial', 'no', 'yes'),
    row('common', 2, 'no', 'yes', 'yes'),
    row('ours-only', 5, 'yes', 'partial', 'no'),
    row('shared', 5, 'yes', 'yes', 'no'),
    row('unverified', 6, 'yes', 'unknown', 'unknown'),
    row('checked-once', 7, 'yes', 'no', 'unknown'),
    row('nobody', 3, 'no', 'no', 'unknown'),
  ],
}

const snapshot: Snapshot = {
  scanId: 'scan-1',
  sourceId: 'a',
  at: map.at,
  head: 'abcdef1234567',
  previousHead: '1234567abcdef',
  commits: [
    { hash: '1111111aaaa', at: '2026-11-23T10:00:00Z', author: 'x', subject: 'feat: add a | pipe' },
    { hash: '2222222bbbb', at: '2026-11-22T10:00:00Z', author: 'x', subject: 'chore: bump' },
  ],
  changelog: ['v2.0.0', 'Worktrees'],
  signals: [],
  detected: [],
  summary: null,
  warnings: ['clone failed; check the URL'],
}

describe('comparison report', () => {
  it('ranks “they have, we don’t” by priority and lists what only notrecode has', () => {
    assert.deepStrictEqual(
      Comparison.theyHaveWeDont(map).map(entry => entry.id),
      ['first', 'common', 'late'],
    )
    assert.deepStrictEqual(
      Comparison.weHaveTheyDont(map).map(entry => entry.id),
      ['ours-only', 'checked-once'],
      'a row nobody else was checked for is unknown, not exclusively ours',
    )
  })

  it('does not rank shipped work as a gap, and keeps a gap that is real', () => {
    const ours = (id: string) => {
      const feature = catalog.find(candidate => candidate.id === id)
      if (feature === undefined) throw new Error(`no catalog feature ${id}`)
      return feature.curated.notrecode?.[0]
    }
    assert.strictEqual(ours('doctor-completions'), 'yes', '`notre doctor` shipped: it cannot be a gap any more')
    assert.strictEqual(ours('traces'), 'yes', 'traces and run inspection shipped: they cannot be a gap any more')
    assert.strictEqual(ours('browser'), 'no', 'the in-app browser (G23) is still missing, so the gap stays')
  })

  it('renders the matrix, gaps, unique features and notable changes deterministically', () => {
    const markdown = Comparison.renderReport({ map, snapshots: [snapshot] })
    assert.strictEqual(markdown, Comparison.renderReport({ map, snapshots: [snapshot] }))
    assert.include(markdown, '| Feature | notrecode | A | B |')
    assert.include(markdown, '| Feature first | ◐ ours first | ✗ evidence | ✓ evidence |')
    assert.include(markdown, '| Feature nobody | ✗ ours nobody | ✗ evidence | ? |')
    assert.include(markdown, '1. **Feature first** (tools) — notrecode ◐ ours first. Have it: B.')
    assert.include(markdown, '3. **Feature late** (tools) — notrecode ✗ ours late. Have it: A, B.')
    const unique = markdown.slice(markdown.indexOf('## We have; full counterpart not confirmed in watched projects'))
    assert.include(unique, '1. **Feature ours-only** — ours ours-only (partial elsewhere: A)')
    assert.include(unique, '2. **Feature checked-once** — ours checked-once (not verified in: B)', 'a peer nobody read is named')
    assert.include(unique, '1 cell(s) above are not verified: a project nobody checked is unknown, never absent.')
    assert.notInclude(unique, 'Feature unverified', 'unknown cells are not counted as absence')
    assert.include(markdown, '| Feature unverified | ✓ ours unverified | ? | ? |', 'the matrix still shows it, glyphs only')
    assert.include(markdown, '2 new commit(s) since `1234567`; 1 notable.')
    assert.include(markdown, '- `1111111` feat: add a \\| pipe (2026-11-23)', 'pipes are escaped inside tables and lists')
    assert.notInclude(markdown, 'chore: bump')
    assert.include(markdown, '- ⚠ clone failed; check the URL')
    assert.include(markdown, '### B\n\nNot scanned yet.')
    assert.notInclude(markdown, 'Cohort', 'one cohort keeps the single matrix')
  })

  it('renders later cohorts as compact glyph tables that skip rows nobody in them is known for', () => {
    const cohorts: FeatureMap = {
      ...map,
      projects: [
        { id: 'a', name: 'A', cohort: 'Harnesses', head: null, scannedAt: null },
        { id: 'b', name: 'B', cohort: 'Orchestrators', head: null, scannedAt: null },
      ],
    }
    const markdown = Comparison.renderReport({ map: cohorts, snapshots: [], gapLimit: 2 })
    assert.include(markdown, '| Project | Cohort | Read at | Scanned |')
    assert.include(markdown, '## Capability matrix: Harnesses')
    assert.include(markdown, '| Feature | notrecode | A |\n')
    assert.include(markdown, '## Capability matrix: Orchestrators\n\n| Group | Feature | notrecode | B |')
    assert.include(markdown, '| tools | Feature late | ✗ | ✓ |\n|  | Feature first | ◐ | ✓ |')
    assert.notInclude(markdown, '| Feature nobody | ✗ | ? |', 'an all-unknown row is left out of a compact table')
    assert.include(markdown, '1 lower-priority gap(s) more: see the matrix.')
  })
})
