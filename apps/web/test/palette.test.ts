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
  pendingReview: null,
  heldBudgets: [],
}

describe('command palette rows', () => {
  it('lists the page actions at rest, adding the pending and running ones', () => {
    const rows = Palette.rows({ query: '', hits: [hit('t2', 'Other thread')], context })
    assert.deepStrictEqual(
      rows.map(row => row.key),
      ['action:new-thread', 'action:change-model', 'action:open-settings', 'action:approve', 'action:reject', 'action:wake-me', 'action:interrupt'],
    )
  })

  it('offers the pending review decision, the resume of each budget holding runs, and nothing on a new thread', () => {
    const rows = Palette.rows({
      query: '',
      hits: [],
      context: { ...context, busy: false, pendingApproval: null, pendingReview: { reviewId: 'review-1' }, heldBudgets: [{ budgetId: 'daily', runs: 2 }] },
    })
    assert.deepStrictEqual(
      rows.slice(3).map(row => [row.key, row.label, row.action]),
      [
        ['action:accept-review', 'Accept review', { _tag: 'AcceptReview', reviewId: 'review-1' }],
        ['action:reject-review', 'Reject review', { _tag: 'RejectReview', reviewId: 'review-1' }],
        ['action:resume-budget:daily', 'Resume runs held by daily', { _tag: 'ResumeBudget', budgetId: 'daily' }],
        ['action:wake-me', 'Wake me when…', { _tag: 'WakeMe', threadId: 't1' }],
      ],
    )
    assert.deepStrictEqual(
      Palette.rows({ query: 'wake', hits: [], context: { ...context, threadId: '' } }).map(row => row.key),
      [],
      'no thread, nothing to wake on',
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
    assert.strictEqual(Palette.nextKey(rows, 'action:wake-me', 1), 'action:new-thread')
    assert.strictEqual(Palette.nextKey(rows, 'action:new-thread', -1), 'action:wake-me')
  })
})
