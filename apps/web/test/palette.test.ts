import { assert, describe, it } from '@effect/vitest'
import type { ThreadSearchHit } from '@maocode/threads/contracts'
import { Palette } from '../src/web/views/palette.ts'
import { type PaletteTool, toolFormFor } from '../src/web/views/palette-tools.ts'
import { PaletteTools } from '../src/web/views/palette-tools-body.ts'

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

const tool = (operation: string, inputSchema: PaletteTool['inputSchema'], extra: Partial<PaletteTool> = {}): PaletteTool => ({
  operation,
  kind: 'mutation',
  description: `${operation} does it.`,
  readOnly: false,
  destructive: false,
  inputSchema,
  outputSchema: {},
  ...extra,
})

describe('generated palette actions', () => {
  const tools = [
    tool('notes.add', {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string' },
        limit: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } },
        due: { type: 'object', properties: { day: { type: 'integer' } } },
        extra: {},
        pinned: { type: 'boolean' },
      },
    }),
    tool('notes.remove', { type: 'object', required: ['id', 'confirm'], properties: { id: { type: 'string' }, confirm: { type: 'boolean', enum: [true] } } }),
  ]

  it('every exposed operation is a row once there is a query, after the curated actions and before the threads', () => {
    const rows = Palette.rows({ query: 'new', hits: [hit('t9', 'new ideas')], context, tools })
    assert.deepStrictEqual(
      rows.filter(row => !row.key.startsWith('action:')).map(row => row.key),
      ['thread:t9'],
    )
    const notes = Palette.rows({ query: 'notes', hits: [hit('t9', 'notes')], context, tools })
    // Curated actions the query happens to match stay first.
    const firstTool = notes.findIndex(row => row.key.startsWith('tool:'))
    assert.isTrue(notes.slice(0, firstTool).every(row => row.key.startsWith('action:')))
    assert.deepStrictEqual(
      notes.slice(firstTool).map(row => row.key),
      ['tool:notes.add', 'tool:notes.remove', 'thread:t9'],
    )
    assert.deepStrictEqual(notes[firstTool]?.action, { _tag: 'OpenTool', operation: 'notes.add' })
    assert.notInclude(
      Palette.rows({ query: '', hits: [], context, tools }).map(row => row.key),
      'tool:notes.add',
    )
  })

  it('a filled form becomes the input its schema expects: numbers, lists, nested keys, JSON, booleans; empty fields are left out', () => {
    const add = tools[0]
    assert.isDefined(add)
    if (add === undefined) return
    const form = { ...toolFormFor('notes.add'), values: { text: 'hi', limit: '3', tags: 'a, b', 'due.day': '4', extra: '{"x":1}', pinned: 'true', unused: '' } }
    assert.deepStrictEqual(PaletteTools.inputOf(add, form), {
      input: { text: 'hi', limit: 3, tags: ['a', 'b'], due: { day: 4 }, extra: { x: 1 }, pinned: true },
    })
    assert.deepStrictEqual(PaletteTools.inputOf(add, toolFormFor('notes.add')), { error: 'fill in text' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, values: { text: 'hi', limit: '1.5' } }), { error: 'limit needs an integer' })
    assert.deepStrictEqual(PaletteTools.inputOf(add, { ...form, values: { text: 'hi', extra: '{' } }), { error: 'extra is not JSON' })
  })

  it('a destructive action runs only once confirmed, and the confirmation sets the opt-in field', () => {
    const remove = tools[1]
    assert.isDefined(remove)
    if (remove === undefined) return
    assert.isTrue(PaletteTools.isDestructive(remove))
    const form = { ...toolFormFor('notes.remove'), values: { id: 'n1' } }
    assert.include(Object.values(PaletteTools.inputOf(remove, form)).join(''), 'confirm first')
    assert.deepStrictEqual(PaletteTools.inputOf(remove, { ...form, confirmed: true }), { input: { id: 'n1', confirm: true } })
  })
})
