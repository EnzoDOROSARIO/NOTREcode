import { assert, describe, it } from '@effect/vitest'
import type { ThreadSearchHit } from '@maocode/threads/contracts'
import { Palette } from '../src/web/views/palette.ts'

const hit = (id: string, title: string): ThreadSearchHit => ({
  thread: {
    id,
    title,
    project: null,
    createdBy: { id: 'web-dev', kind: 'human', installation: null },
    createdAt: 1,
    updatedAt: 2,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  snippet: `${title} snippet`,
  matches: 1,
})

const context = {
  threadId: 't1',
  runId: 'run-1',
  busy: true,
  pendingApproval: { runId: 'run-1', approval: 'approval-1' },
}

describe('command palette rows', () => {
  it('lists the page actions at rest, adding the pending and running ones', () => {
    const rows = Palette.rows({ query: '', hits: [hit('t2', 'Other thread')], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['action:new-thread', 'action:change-model', 'action:open-settings', 'action:approve', 'action:reject', 'action:interrupt'],
    )
  })

  it('leaves out approval and interrupt when no run waits on them', () => {
    const rows = Palette.rows({ query: '', hits: [], context: { ...context, busy: false, pendingApproval: null } })
    assert.notInclude(
      rows.map(row => row.key),
      'action:approve',
    )
    assert.notInclude(
      rows.map(row => row.key),
      'action:interrupt',
    )
  })

  it('fuzzy-filters actions by label or keyword', () => {
    const rows = Palette.rows({ query: 'stop', hits: [], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['action:interrupt'],
    )
    const settings = Palette.rows({ query: 'sett', hits: [], context })
    assert.deepStrictEqual(
      settings.map(row => row.key),
      ['action:open-settings'],
    )
  })

  it('lists threads from threads.search only while there is a query', () => {
    const rows = Palette.rows({ query: 'other', hits: [hit('t2', 'Other thread')], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['thread:t2'],
    )
    assert.deepStrictEqual(
      Palette.rows({ query: '', hits: [hit('t2', 'Other thread')], context }).filter(row => row.key.startsWith('thread:')),
      [],
    )
  })

  it('wraps the highlight through every row', () => {
    const rows = Palette.rows({ query: '', hits: [], context: { ...context, busy: false, pendingApproval: null } })
    assert.strictEqual(Palette.nextKey(rows, '', 1), 'action:new-thread')
    assert.strictEqual(Palette.nextKey(rows, 'action:new-thread', 1), 'action:change-model')
    assert.strictEqual(Palette.nextKey(rows, 'action:open-settings', 1), 'action:new-thread')
    assert.strictEqual(Palette.nextKey(rows, 'action:new-thread', -1), 'action:open-settings')
  })
})
