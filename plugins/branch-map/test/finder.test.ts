import { assert, describe, it } from '@effect/vitest'
import { type FinderBranch, type FinderRevision, momentOf, parseQuery, search } from '../src/finder.ts'

const hour = 3_600_000
const now = Date.UTC(2026, 11, 15, 12)

const branches: ReadonlyArray<FinderBranch> = [
  { id: 'b1', name: 'palette-scope-chip', threadTitle: 'Palette scope chip', rank: 3, at: now - 2 * hour },
  { id: 'b2', name: 'fix-vcs-phone', threadTitle: 'VCS on a phone', rank: 0, at: now - 30 * hour },
  { id: 'b3', name: 'land-line-queue', threadTitle: null, rank: 4, at: now - 10 * 24 * hour },
]
const revisions: ReadonlyArray<FinderRevision> = [
  {
    branch: 'b1',
    changeId: 'kxqmzlnw',
    commitId: '3f2a9c01',
    title: 'feat(palette): one scope chip',
    description: 'feat(palette): one scope chip',
    at: now - 2 * hour,
    files: ['plugins/palette/src/palette.tsx'],
  },
  {
    branch: 'b2',
    changeId: 'ypsrtovk',
    commitId: '9e1d77aa',
    title: 'fix(web): settle the stop button',
    description: 'fix(web): settle the stop button',
    at: now - 30 * hour,
    files: [],
  },
]

describe('finder', () => {
  it('reads after:, before: and relative windows out of the query', () => {
    const query = parseQuery('palette after:3d before:2026-12-15', 'any', now)
    assert.strictEqual(query.text, 'palette')
    assert.strictEqual(query.from, now - 72 * hour)
    assert.strictEqual(query.to, Date.parse('2026-12-15'))
    assert.deepStrictEqual(query.inline, ['after:3d', 'before:2026-12-15'])
    assert.strictEqual(momentOf('2w', now), now - 336 * hour)
    assert.isUndefined(momentOf('soon', now))
  })

  it('finds branches by name and thread title, ranked by urgency', () => {
    const groups = search({ query: parseQuery('p', 'any', now), lane: 'branch', branches, revisions })
    assert.deepStrictEqual(
      groups.map(group => group.lane),
      ['branch'],
    )
    assert.deepStrictEqual(
      groups[0]?.hits.map(hit => hit.branch),
      ['b2', 'b1'],
    )
  })

  it('finds a revision by change id prefix, commit id prefix and title', () => {
    for (const text of ['kxq', '3f2a', 'scope chip']) {
      const groups = search({ query: parseQuery(text, 'any', now), lane: 'revision', branches, revisions })
      assert.deepStrictEqual(
        groups[0]?.hits.map(hit => (hit._tag === 'Revision' ? hit.changeId : '')),
        ['kxqmzlnw'],
        text,
      )
    }
  })

  it('narrows to a time-range chip, and to the window the query names', () => {
    const day = search({ query: parseQuery('', '24h', now), lane: 'all', branches, revisions })
    assert.deepStrictEqual(
      day.flatMap(group => group.hits.map(hit => hit.branch)),
      ['b1'],
    )
    const older = search({ query: parseQuery('before:1d', 'any', now), lane: 'branch', branches, revisions })
    assert.deepStrictEqual(
      older.flatMap(group => group.hits.map(hit => hit.branch)),
      ['b2', 'b3'],
    )
  })

  it('caps each lane under All and reports the total', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `m${index}`, name: `many-${index}`, threadTitle: null, rank: 4, at: now - index * hour }))
    const [group] = search({ query: parseQuery('many', 'any', now), lane: 'all', branches: many, revisions: [] })
    assert.strictEqual(group?.hits.length, 5)
    assert.strictEqual(group?.total, 12)
  })
})
