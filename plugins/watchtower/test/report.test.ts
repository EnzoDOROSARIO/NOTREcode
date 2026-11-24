import { assert, describe, it } from '@effect/vitest'
import type { Cell, FeatureMap, FeatureRow, FeatureStatus } from '../src/contracts.ts'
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
  it('ranks “they have, we don’t” by priority and lists what only maocode has', () => {
    assert.deepStrictEqual(
      Comparison.theyHaveWeDont(map).map(entry => entry.id),
      ['first', 'common', 'late'],
    )
    assert.deepStrictEqual(
      Comparison.weHaveTheyDont(map).map(entry => entry.id),
      ['ours-only'],
    )
  })

  it('renders the matrix, gaps, unique features and notable changes deterministically', () => {
    const markdown = Comparison.renderReport({ map, snapshots: [snapshot] })
    assert.strictEqual(markdown, Comparison.renderReport({ map, snapshots: [snapshot] }))
    assert.include(markdown, '| Feature | maocode | A | B |')
    assert.include(markdown, '| Feature first | ◐ ours first | ✗ evidence | ✓ evidence |')
    assert.include(markdown, '| Feature nobody | ✗ ours nobody | ✗ evidence | ? |')
    assert.include(markdown, '1. **Feature first** (tools) — maocode ◐ ours first. Have it: B.')
    assert.include(markdown, '3. **Feature late** (tools) — maocode ✗ ours late. Have it: A, B.')
    assert.include(markdown, '**Feature ours-only** — ours ours-only (partial elsewhere: A)')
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
    assert.include(markdown, '| Feature | maocode | A |\n')
    assert.include(markdown, '## Capability matrix: Orchestrators\n\n| Group | Feature | maocode | B |')
    assert.include(markdown, '| tools | Feature late | ✗ | ✓ |\n|  | Feature first | ◐ | ✓ |')
    assert.notInclude(markdown, '| Feature nobody | ✗ | ? |', 'an all-unknown row is left out of a compact table')
    assert.include(markdown, '1 lower-priority gap(s) more: see the matrix.')
  })
})
